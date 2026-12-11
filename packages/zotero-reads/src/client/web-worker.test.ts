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
import {
  PACK_COMPAT,
  PACK_INDEX_BYTES,
  parseIndex,
} from "@zotlit/resource-pack/format.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { StartWebWorkerOptions, WebWorkerPack } from "./web-worker.ts";
import {
  readWebWorkerWasm,
  replicaDirectory,
  startWebWorker,
} from "./web-worker.ts";

import { FLOOR_PIECE_URL_GLOBAL } from "#contract/web-worker.ts";
import { WORKER_CLOSED } from "#contract/worker-signal.ts";

const WASM = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);

const noRequest: StartWebWorkerOptions["send"] = () =>
  Promise.reject(new Error("This test sends no Web API request"));

async function entry(
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
  upstreamVersion?: string,
): Promise<PackSource> {
  return { name, bytes, sha256: await sha256Hex(bytes), upstreamVersion };
}

const OTHER_WASM = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0]);

const ACCEPTED = "1.0.0-beta.2";

const engineEntry = () => entry("sqlite-engine", WASM, ACCEPTED);

function packOver(pack: Uint8Array): WebWorkerPack {
  return {
    locate: Effect.succeed({ version: "1.0.0", url: "app://pack/main.js" }),
    accepted: (name) =>
      Effect.promise(async () => ({
        name,
        version: ACCEPTED,
        sha256: await sha256Hex(WASM),
        tokenizerVersion: 1,
      })),
    readEntry: (_location, name) =>
      Effect.promise(async () =>
        readPackEntry(bytesRange(pack), {
          name,
          version: ACCEPTED,
          sha256: await sha256Hex(WASM),
        }),
      ),
  };
}

async function packOf(
  entries: readonly PackSource[],
  compat?: number,
): Promise<WebWorkerPack> {
  return packOver(await writePack({ entries, compat }));
}

const readOf = (pack: () => Promise<WebWorkerPack>) =>
  Effect.promise(() => pack()).pipe(
    Effect.flatMap((pack) => readWebWorkerWasm(pack)),
  );

describe("readWebWorkerWasm", () => {
  it.effect("gives the wasm of a pack with the SQLite engine", () =>
    Effect.gen(function* () {
      const read = yield* readOf(async () => packOf([await engineEntry()]));
      expect(read.kind).toBe("ready");
      if (read.kind !== "ready") return;
      expect(Array.from(read.wasm)).toEqual(Array.from(WASM));
      expect(read.tokenizerVersion).toBe(1);
    }),
  );

  it.effect("states that the pack is absent when it is not installed", () =>
    Effect.gen(function* () {
      const read = yield* readWebWorkerWasm({
        locate: Effect.succeed(null),
        accepted: (entry) =>
          cannotFail("An absent pack has no entry to accept", entry),
        readEntry: (entry) =>
          cannotFail("An absent pack has no entry to read", entry),
      });
      expect(read).toEqual({ kind: "pack-absent" });
    }),
  );

  it.effect(
    "states that the pack is outdated when it lacks the SQLite engine",
    () =>
      Effect.gen(function* () {
        const read = yield* readOf(async () =>
          packOf([await entry("pandoc-engine", WASM, "1.0.0")]),
        );
        expect(read).toEqual({ kind: "pack-outdated" });
      }),
  );

  it.effect("gives the accepted engine whatever version its entry states", () =>
    Effect.gen(function* () {
      const read = yield* readOf(async () =>
        packOf([await entry("sqlite-engine", WASM, "3.48.0-build4")]),
      );
      expect(read.kind).toBe("ready");
    }),
  );

  it.effect.each([
    ["pack-outdated", "0.9.0"],
    ["pack-outdated", undefined],
    ["pack-outdated", "1.0.0-beta.1"],
    ["plugin-outdated", "1.0.0-beta.10"],
    ["plugin-outdated", "1.0.0"],
    ["pack-damaged", ACCEPTED],
  ] as const)(
    `gives %s for another SQLite engine whose entry states version %s, with ${ACCEPTED} accepted`,
    ([kind, version]) =>
      Effect.gen(function* () {
        const read = yield* readOf(async () =>
          packOf([await entry("sqlite-engine", OTHER_WASM, version)]),
        );
        expect(read).toEqual({ kind });
      }),
  );

  it.effect(
    "states that the plugin is outdated for a pack of a newer format",
    () =>
      Effect.gen(function* () {
        const read = yield* readOf(async () =>
          packOf([await engineEntry()], PACK_COMPAT + 1),
        );
        expect(read).toEqual({ kind: "plugin-outdated" });
      }),
  );

  it.effect(
    "states that the pack is damaged when the SQLite engine fails its hash",
    () =>
      Effect.gen(function* () {
        const read = yield* readOf(async () => {
          const bytes = await writePack({ entries: [await engineEntry()] });
          const [engine] = parseIndex(
            bytes.subarray(0, PACK_INDEX_BYTES),
          )!.entries;
          const at = engine!.offset;
          bytes[at] = bytes[at] === 0x41 ? 0x42 : 0x41;
          return packOver(bytes);
        });
        expect(read).toEqual({ kind: "pack-damaged" });
      }),
  );
});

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
            send: noRequest,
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
            send: noRequest,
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
