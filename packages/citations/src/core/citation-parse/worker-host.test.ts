import type { AnchoredRecord } from "#worker/citation-index/store.ts";
import { it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber, Queue } from "effect";
import type { RpcMessage } from "effect/rpc";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { ParseError } from "./client.ts";
import { ParseFailed, ParseSuperseded, ParseWorkerDied } from "./client.ts";
import { makeRecoveringParseClient } from "./recovering-client.ts";
import { connectParseWorker } from "./worker-host.ts";

import {
  cancellableParse,
  makeParseHarness,
} from "#__fixtures__/citation-parse.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

class WorkerPort extends EventTarget {
  terminated = false;

  readonly sent: Queue.Queue<RpcMessage.FromClientEncoded>;

  constructor(sent: Queue.Queue<RpcMessage.FromClientEncoded>) {
    super();
    this.sent = sent;
  }

  postMessage(message: [number, RpcMessage.FromClientEncoded?]) {
    if (message[0] === 0 && message[1])
      Queue.offerUnsafe(this.sent, message[1]);
  }

  reply(id: string | number, path: string, generation: number) {
    this.replyText(
      id,
      JSON.stringify({ path, generation, record: { citekeys: [] } }),
    );
  }

  replyText(id: string | number, value: string) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: [
          1,
          {
            _tag: "Exit",
            requestId: id,
            exit: { _tag: "Success", value },
          },
        ],
      }),
    );
  }

  readonly stopped = Promise.withResolvers<void>();

  terminate() {
    this.terminated = true;
    this.stopped.resolve();
  }
}

const fakeWorkers = Effect.gen(function* () {
  const spawned = yield* Queue.make<WorkerPort>();
  const sent = yield* Queue.make<RpcMessage.FromClientEncoded>();
  vi.stubGlobal(
    "Worker",
    class extends WorkerPort {
      constructor() {
        super(sent);
      }
      override addEventListener(
        ...args: Parameters<EventTarget["addEventListener"]>
      ) {
        super.addEventListener(...args);
        if (args[0] === "message") Queue.offerUnsafe(spawned, this);
      }
    },
  );
  yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));
  return { spawned };
});

const objectUrls = Effect.gen(function* () {
  const created: string[] = [];
  const revoked: string[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    const url = `blob:parse-worker-${created.length}`;
    created.push(url);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url);
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => vi.restoreAllMocks()));
  return { created, revoked };
});

it.effect(
  "accepts readiness from a worker that starts before the next task",
  () =>
    Effect.gen(function* () {
      const sent = yield* Queue.make<RpcMessage.FromClientEncoded>();
      vi.stubGlobal(
        "Worker",
        class extends WorkerPort {
          constructor() {
            super(sent);
            queueMicrotask(() =>
              this.dispatchEvent(new MessageEvent("message", { data: [0] })),
            );
          }
          override postMessage(
            message: [number, RpcMessage.FromClientEncoded?],
          ) {
            super.postMessage(message);
            const request = message[1];
            if (request?._tag === "Request")
              queueMicrotask(() => this.reply(request.id, "fast.md", 1));
          }
        },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => vi.unstubAllGlobals()),
      );
      const connection = yield* connectParseWorker("worker source");
      const reply = yield* connection.parse({
        path: "fast.md",
        generation: 1,
        text: "",
      });
      expect(reply).toMatchObject({ path: "fast.md", generation: 1 });
    }),
);

it.effect(
  "cancels one RPC request and rejects its stale reply while another request completes",
  () =>
    Effect.gen(function* () {
      const { spawned } = yield* fakeWorkers;
      const connection = yield* connectParseWorker("worker source");
      const worker = yield* Queue.take(spawned);
      worker.dispatchEvent(new MessageEvent("message", { data: [0] }));
      const call = (generation: number) =>
        connection.parse({ path: "draft.md", generation, text: "" });
      const first = yield* call(1).pipe(Effect.forkChild);
      const request1 = yield* Queue.take(worker.sent);
      expect(request1._tag).toBe("Request");
      if (request1._tag !== "Request") return;
      const second = yield* call(2).pipe(Effect.forkChild);
      const request2 = yield* Queue.take(worker.sent);
      expect(request2._tag).toBe("Request");
      if (request2._tag !== "Request") return;
      yield* Fiber.interrupt(first);
      const firstResult = yield* Fiber.await(first);
      expect(Exit.isFailure(firstResult)).toBe(true);
      const item = yield* Queue.take(worker.sent);
      expect(item).toMatchObject({
        _tag: "Interrupt",
        requestId: request1.id,
      });
      worker.reply(request1.id, "draft.md", 1);
      worker.reply(request2.id, "draft.md", 2);
      const secondResult = yield* Fiber.join(second);
      expect(secondResult).toMatchObject({
        path: "draft.md",
        generation: 2,
      });
      expect(worker.terminated).toBe(false);
    }),
);

it.effect(
  "rejects an in-flight parse on a single connection when its worker dies",
  () =>
    Effect.gen(function* () {
      const { spawned } = yield* fakeWorkers;
      yield* Effect.gen(function* () {
        const connection = yield* connectParseWorker("worker source");
        const pending = yield* connection
          .parse({ path: "draft.md", generation: 1, text: "" })
          .pipe(Effect.forkChild);
        const first = yield* Queue.take(spawned);
        first.dispatchEvent(new MessageEvent("message", { data: [0] }));
        const request1 = yield* Queue.take(first.sent);
        expect(request1._tag).toBe("Request");
        if (request1._tag !== "Request") return;
        first.dispatchEvent(
          Object.assign(new Event("error"), { message: "Worker crashed" }),
        );
        const exit = yield* Fiber.await(pending);
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit))
          expect(Cause.squash(exit.cause)).toBeInstanceOf(ParseWorkerDied);
      }).pipe(Effect.scoped);
    }),
);

it.effect(
  "restarts after a worker death, drops the dead worker's reply, and terminates and revokes on scope close",
  () =>
    Effect.gen(function* () {
      const { spawned } = yield* fakeWorkers;
      const { created, revoked } = yield* objectUrls;
      const workers = yield* Effect.gen(function* () {
        const client = yield* makeRecoveringParseClient(
          connectParseWorker("worker source"),
        );
        yield* client.start;
        const pending = yield* client
          .parse({ path: "draft.md", generation: 1, text: "" })
          .pipe(Effect.forkChild);
        const first = yield* Queue.take(spawned);
        first.dispatchEvent(new MessageEvent("message", { data: [0] }));
        const request1 = yield* Queue.take(first.sent);
        if (request1._tag !== "Request")
          return yield* cannotFail(
            "A started Worker receives the parse request first",
            request1,
          );
        first.dispatchEvent(
          Object.assign(new Event("error"), { message: "Worker crashed" }),
        );
        yield* Effect.promise(() => first.stopped.promise);
        yield* TestClock.adjust(100);
        const second = yield* Queue.take(spawned);
        second.dispatchEvent(new MessageEvent("message", { data: [0] }));
        let request2 = yield* Queue.take(second.sent);
        while (request2._tag !== "Request")
          request2 = yield* Queue.take(second.sent);
        first.reply(request1.id, "stale.md", 2);
        second.reply(request2.id, "draft.md", 3);
        const pendingResult = yield* Fiber.join(pending);
        expect(pendingResult).toMatchObject({
          path: "draft.md",
          generation: 3,
        });
        expect(first.terminated).toBe(true);
        expect(revoked).toEqual(created.slice(0, 1));
        expect(second.terminated).toBe(false);
        return [first, second];
      }).pipe(Effect.scoped);
      expect(workers.every((worker) => worker.terminated)).toBe(true);
      expect(created).toHaveLength(2);
      expect(revoked).toEqual(created);
    }),
);

it.effect.each(["error", "messageerror"])(
  "replaces a worker that sends an %s event while no parse waits",
  (type) =>
    Effect.gen(function* () {
      const { spawned } = yield* fakeWorkers;
      const client = yield* makeRecoveringParseClient(
        connectParseWorker("worker source"),
      );
      yield* client.start;
      const first = yield* Queue.take(spawned);
      first.dispatchEvent(new MessageEvent("message", { data: [0] }));
      first.dispatchEvent(
        Object.assign(new Event(type), { message: "Worker crashed" }),
      );
      yield* TestClock.adjust(100);
      expect(first.terminated).toBe(true);
      const second = yield* Queue.take(spawned);
      second.dispatchEvent(new MessageEvent("message", { data: [0] }));
      const pending = yield* client
        .parse({ path: "draft.md", generation: 1, text: "" })
        .pipe(Effect.forkChild);
      let request = yield* Queue.take(second.sent);
      while (request._tag !== "Request")
        request = yield* Queue.take(second.sent);
      second.reply(request.id, "draft.md", 1);
      const reply = yield* Fiber.join(pending);
      expect(reply).toMatchObject({ path: "draft.md", generation: 1 });
    }),
);

it.effect(
  "replaces a stalled worker after its only caller abandons the parse",
  () =>
    Effect.gen(function* () {
      const { spawned } = yield* fakeWorkers;
      const client = yield* makeRecoveringParseClient(
        connectParseWorker("worker source"),
      );
      yield* client.start;
      const first = yield* Queue.take(spawned);
      first.dispatchEvent(new MessageEvent("message", { data: [0] }));
      const abandoned = yield* client
        .parse({ path: "draft.md", generation: 1, text: "" })
        .pipe(Effect.forkChild);
      const request = yield* Queue.take(first.sent);
      expect(request._tag).toBe("Request");
      yield* Fiber.interrupt(abandoned);
      yield* TestClock.adjust("15 seconds");
      expect(first.terminated).toBe(true);
      yield* TestClock.adjust(100);
      const second = yield* Queue.take(spawned);
      expect(second).not.toBe(first);
    }),
);

it.effect.each([false, true])(
  "starts parsing from layout readiness (%s) and closes with its runtime",
  (ready) =>
    Effect.gen(function* () {
      const { spawned } = yield* fakeWorkers;
      const { runtime, parser, layoutReady } = yield* makeParseHarness(ready);
      if (!ready) {
        const size = yield* Queue.size(spawned);
        expect(size).toBe(0);
        layoutReady();
      }
      const worker = yield* Queue.take(spawned);
      worker.dispatchEvent(new MessageEvent("message", { data: [0] }));
      const pending = yield* cancellableParse(parser, {
        path: "draft.md",
        generation: 1,
        text: "",
      });
      const request = yield* Queue.take(worker.sent);
      expect(request._tag).toBe("Request");
      if (request._tag !== "Request") return;
      worker.reply(request.id, "draft.md", 1);
      const pendingResult = yield* Fiber.join(pending);
      expect(pendingResult).toMatchObject({
        path: "draft.md",
        generation: 1,
      });
      yield* runtime.disposeEffect;
      expect(worker.terminated).toBe(true);
      layoutReady();
      const size = yield* Queue.size(spawned);
      expect(size).toBe(0);
    }),
);

it.effect(
  "retries a failed worker construction before the request deadline",
  () =>
    Effect.gen(function* () {
      const failed = yield* Queue.make<void>();
      const spawned = yield* Queue.make<WorkerPort>();
      const sent = yield* Queue.make<RpcMessage.FromClientEncoded>();
      let attempts = 0;
      vi.stubGlobal(
        "Worker",
        class extends WorkerPort {
          constructor() {
            super(sent);
            if (++attempts === 1) {
              Queue.offerUnsafe(failed, undefined);
              throw new Error("Worker construction failed");
            }
          }
          override addEventListener(
            ...args: Parameters<EventTarget["addEventListener"]>
          ) {
            super.addEventListener(...args);
            if (args[0] === "message") Queue.offerUnsafe(spawned, this);
          }
        },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => vi.unstubAllGlobals()),
      );
      const client = yield* makeRecoveringParseClient(
        connectParseWorker("worker source"),
      );
      yield* client.start;
      const pending = yield* client
        .parse({ path: "draft.md", generation: 1, text: "" })
        .pipe(Effect.forkChild);
      yield* Queue.take(failed);
      yield* TestClock.adjust(100);
      const worker = yield* Queue.take(spawned);
      worker.dispatchEvent(new MessageEvent("message", { data: [0] }));
      const request = yield* Queue.take(sent);
      expect(request._tag).toBe("Request");
      if (request._tag !== "Request") return;
      worker.reply(request.id, "draft.md", 1);
      const pendingResult = yield* Fiber.join(pending);
      expect(pendingResult).toMatchObject({
        path: "draft.md",
        generation: 1,
      });
    }),
);

it.effect(
  "drops a reply that a newer generation superseded before it decodes it",
  () =>
    Effect.gen(function* () {
      const { spawned } = yield* fakeWorkers;
      const connection = yield* connectParseWorker("worker source");
      const worker = yield* Queue.take(spawned);
      worker.dispatchEvent(new MessageEvent("message", { data: [0] }));
      let current = 1;
      const parse = (generation: number) =>
        connection.parse(
          { path: "draft.md", generation, text: "" },
          () => current === generation,
        );
      const first = yield* parse(1).pipe(Effect.forkChild);
      const request1 = yield* Queue.take(worker.sent);
      if (request1._tag !== "Request")
        return yield* cannotFail("The parse request comes first", request1);
      current = 2;
      worker.replyText(request1.id, "not a parse record");
      const failure = yield* Effect.flip(Fiber.join(first));
      expect(failure).toBeInstanceOf(ParseSuperseded);
      const second = yield* parse(2).pipe(Effect.forkChild);
      const request2 = yield* Queue.take(worker.sent);
      if (request2._tag !== "Request")
        return yield* cannotFail("The parse request comes first", request2);
      worker.reply(request2.id, "draft.md", 2);
      const reply = yield* Fiber.join(second);
      expect(reply).toMatchObject({ generation: 2 });
    }),
);

const storeReply = Effect.fnUntraced(function* (
  read: (
    connection: Effect.Success<ReturnType<typeof connectParseWorker>>,
  ) => Effect.Effect<unknown, ParseError>,
  reply: string,
) {
  const { spawned } = yield* fakeWorkers;
  const connection = yield* connectParseWorker("worker source");
  const worker = yield* Queue.take(spawned);
  worker.dispatchEvent(new MessageEvent("message", { data: [0] }));
  const pending = yield* read(connection).pipe(Effect.forkChild);
  const request = yield* Queue.take(worker.sent);
  if (request._tag !== "Request")
    return yield* cannotFail("The store request comes first", request);
  worker.replyText(request.id, reply);
  return yield* Fiber.await(pending);
});

it.effect("decodes the stored records of each citation form", () =>
  Effect.gen(function* () {
    const scanned = scanNote(
      [
        "See [@doe2024, p. 4] and @roe2025.",
        "[[Note]] [[Note#cite:locator=4]] [[Other#cite:]]",
        "[](zotero://open/library/items/ABCD2345?annotation=EFGH6789)",
        "[label](zotero://open/library/items/ABCD2345?annotation=EFGH6789)",
        "[](zotero://open/library/items/ABCD2345)",
      ].join("\n"),
    );
    const record: AnchoredRecord = {
      path: "draft.md",
      mtime: 1,
      size: 2,
      scannerRevision: 1,
      anchors: "anchors",
      citekeys: scanned.citekeys,
      wikilinks: scanned.wikilinks,
      malformedWikilinks: scanned.malformedWikilinks,
      annotations: scanned.annotations,
      malformedAnnotationCitations: scanned.malformedAnnotationCitations,
    };
    expect({
      citekeys: record.citekeys.length,
      wikilinks: record.wikilinks.length,
      malformedWikilinks: record.malformedWikilinks.length,
      annotations: record.annotations.length,
      malformedAnnotationCitations: record.malformedAnnotationCitations.length,
    }).toEqual({
      citekeys: 2,
      wikilinks: 2,
      malformedWikilinks: 1,
      annotations: 2,
      malformedAnnotationCitations: 1,
    });
    const exit = yield* storeReply(
      (connection) => connection.records("app", ["draft.md"]),
      JSON.stringify([record]),
    );
    expect(exit).toStrictEqual(Exit.succeed([record]));
  }),
);

it.effect.each([
  ["records", "malformed JSON", "[{"],
  ["records", "a wrong shape", JSON.stringify([{ path: "draft.md" }])],
  ["restore", "malformed JSON", "not json"],
  ["restore", "a wrong shape", JSON.stringify([{ path: 1 }])],
] as const)("fails a %s reply of %s with ParseFailed", ([kind, , reply]) =>
  Effect.gen(function* () {
    const exit = yield* storeReply(
      (connection) =>
        kind === "records"
          ? connection.records("app", ["draft.md"])
          : connection.restore("app"),
      reply,
    );
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit))
      expect(Cause.squash(exit.cause)).toBeInstanceOf(ParseFailed);
  }),
);
