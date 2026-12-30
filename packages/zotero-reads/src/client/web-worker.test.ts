import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Redacted,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { resolveObjectURL } from "node:buffer";

import { regex } from "@zotlit/config/regex";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { StartWebWorkerOptions } from "./web-worker.ts";
import { replicaDirectory, startWebWorker } from "./web-worker.ts";

import { FLOOR_PIECE_URL_GLOBAL } from "#contract/web-worker.ts";
import { WORKER_CLOSED } from "#contract/worker-signal.ts";

const WASM = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);

const noRequest = stubService<StartWebWorkerOptions["http"]>("HttpClient", {});

type HostWorker = ReturnType<NonNullable<StartWebWorkerOptions["spawn"]>>;

const textOf = (url: string) => resolveObjectURL(url)!.text();

describe("startWebWorker", () => {
  it.effect(
    "starts the Worker on its code, names the Temporal piece before it, and sends the initial message",
    () =>
      Effect.gen(function* () {
        const posted = yield* Deferred.make<unknown>();
        let spawnedAt = "";
        const listeners: Array<(event: { data: unknown }) => void> = [];
        const standIn = Object.assign(
          {} satisfies Partial<HostWorker> as HostWorker,
          {
            postMessage: (message: unknown) => {
              Deferred.doneUnsafe(posted, Effect.succeed(message));
              if (Array.isArray(message) && message[0] === 1)
                for (const listener of listeners)
                  listener({ data: WORKER_CLOSED });
            },
            addEventListener: (
              type: string,
              listener: (event: { data: unknown }) => void,
            ) => {
              if (type !== "message") return;
              listeners.push(listener);
              queueMicrotask(() => listener({ data: [0] }));
            },
            removeEventListener: () => {},
            terminate: () => {},
          },
        );
        const scope = yield* Scope.make();
        yield* startWebWorker(
          {
            code: {
              source: new Blob(["/* worker */"]),
              floor: new Blob(["/* floor */"]),
            },
            wasm: WASM.slice(),
            tokenizerVersion: 1,
          },
          {
            config: {
              source: "web-api",
              apiKey: Redacted.make("loaderkey000000000000000"),
              baseUrl: "https://api.zotero.test",
              poolDirectory: "/zotlit/loader",
              logLevel: null,
            },
            storage: "memory",
            http: noRequest,
            spawn: (url) => {
              spawnedAt = url;
              return standIn;
            },
          },
        ).pipe(Scope.provide(scope));
        const init = yield* Deferred.await(posted);
        const worker = yield* Effect.promise(() => textOf(spawnedAt));
        const [prologue, source] = worker.split("\n");
        const piece = regex('= "(?<url>[^"]+)";$').exec(prologue!)!.groups.url;
        expect(prologue).toBe(
          `self[${JSON.stringify(FLOOR_PIECE_URL_GLOBAL)}] = ${JSON.stringify(piece)};`,
        );
        expect(source).toBe("/* worker */");
        const text = yield* Effect.promise(() => textOf(piece));
        expect(text).toBe("/* floor */");
        expect(JSON.stringify(init)).toContain('"memory"');
        expect(JSON.stringify(init)).toContain('"tokenizerVersion":1');
        yield* Scope.close(scope, Exit.void);
        expect(resolveObjectURL(spawnedAt)).toBeUndefined();
        expect(resolveObjectURL(piece)).toBeUndefined();
      }),
  );
});

class ClosingWorker extends EventTarget {
  readonly initialized = Deferred.makeUnsafe<void>();
  readonly closeAsked = Deferred.makeUnsafe<void>();
  readonly steps: string[] = [];
  constructor() {
    super();
    queueMicrotask(() =>
      this.dispatchEvent(new MessageEvent("message", { data: [0] })),
    );
  }
  postMessage(data: unknown): void {
    Deferred.doneUnsafe(this.initialized, Exit.void);
    if (Array.isArray(data) && data[0] === 1)
      Deferred.doneUnsafe(this.closeAsked, Exit.void);
  }
  terminate(): void {
    this.steps.push("terminated");
  }
  closed(): void {
    this.steps.push("closed");
    this.dispatchEvent(new MessageEvent("message", { data: WORKER_CLOSED }));
  }
}

describe("the close of a started Web Worker", () => {
  it.effect(
    "ends only after the Worker confirms that it closed its storage, so the removal of its folder runs after it",
    () =>
      Effect.gen(function* () {
        const spawned = Deferred.makeUnsafe<ClosingWorker>();
        const scope = yield* Scope.make();
        yield* startWebWorker(
          {
            code: {
              source: new Blob(["/* worker */"]),
              floor: new Blob(["/* floor */"]),
            },
            wasm: WASM.slice(),
            tokenizerVersion: 1,
          },
          {
            config: {
              source: "web-api",
              apiKey: Redacted.make("closekey0000000000000000"),
              baseUrl: "https://api.zotero.test",
              poolDirectory: "/zotlit/close",
              logLevel: null,
            },
            http: noRequest,
            spawn: () => {
              const worker = new ClosingWorker();
              Deferred.doneUnsafe(spawned, Exit.succeed(worker));
              return worker as ClosingWorker & HostWorker;
            },
          },
        ).pipe(Scope.provide(scope));
        const worker = yield* Deferred.await(spawned);
        yield* Deferred.await(worker.initialized);
        const closing = yield* Scope.close(scope, Exit.void).pipe(
          Effect.andThen(
            Effect.sync(() => worker.steps.push("folder removed")),
          ),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.await(worker.closeAsked);
        yield* TestClock.adjust(Duration.seconds(4));
        expect(worker.steps).toEqual([]);

        worker.closed();
        yield* Fiber.join(closing);
        expect(worker.steps).toEqual([
          "closed",
          "terminated",
          "folder removed",
        ]);
      }),
  );
});

describe("replicaDirectory", () => {
  it("gives each vault its own pool directory", () => {
    expect(replicaDirectory("a1b2c3d4e5f60718")).toBe(
      "/zotlit/a1b2c3d4e5f60718",
    );
  });
});
