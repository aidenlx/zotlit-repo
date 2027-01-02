import type { LogRecord } from "#kit/log.ts";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { anyOf, objectContaining } from "@zotlit/shared/__fixtures__/matchers";

import { replaceLogSink } from "#kit/log.ts";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {
    formatValue(): Promise<string | null> {
      return Promise.resolve(null);
    }
  };
});

import { Effect, Exit, Layer, ManagedRuntime, Scope } from "effect";
import { MixedScheduler, Scheduler } from "effect/Scheduler";

import { WalCheckpoint, layerWalCheckpoint } from "./freshness.ts";

import { ApplicationBlur } from "#kit/application-blur.ts";
import { layerZoteroDB } from "#kit/db.ts";
import { layerZoteroNotifier } from "#kit/notifier.ts";
import { layerZoteroPrefs } from "#kit/prefs.ts";
import { layerCompanionPrefs } from "#prefs/index.ts";
import { repaintOnChange } from "#status/index.ts";

const applicationBlur = {
  callback: undefined as (() => void) | undefined,
  disposed: false,
  registered: false,
};

function registerBlur(callback: () => void): Disposable {
  applicationBlur.callback = callback;
  applicationBlur.registered = true;
  return {
    [Symbol.dispose]() {
      applicationBlur.disposed = true;
    },
  };
}

async function registerFreshness(register: typeof registerBlur) {
  const blur = Layer.succeed(ApplicationBlur, {
    observe: Effect.fnUntraced(function* (listener: () => void) {
      yield* Effect.acquireDisposable(Effect.sync(() => register(listener)));
    }),
  });
  const layerPrefs = layerCompanionPrefs.pipe(Layer.provide(layerZoteroPrefs));
  // Fake timers hold setImmediate, so the fibers of the test run on microtasks.
  const runtime = ManagedRuntime.make(
    layerWalCheckpoint.pipe(
      Layer.provideMerge(layerPrefs),
      Layer.provide(Layer.mergeAll(layerZoteroDB, layerZoteroNotifier, blur)),
      Layer.provideMerge(Layer.succeed(Scheduler, new MixedScheduler("sync"))),
    ),
  );
  const checkpoint = await runtime.runPromise(Effect.service(WalCheckpoint));
  return {
    status: () => runtime.runSync(checkpoint.status),
    writeNow: () => runtime.runPromise(checkpoint.writeNow),
    onChange(listener: () => void) {
      const scope = Scope.makeUnsafe();
      runtime.runSync(Scope.provide(repaintOnChange(listener), scope));
      return () => runtime.runSync(Scope.close(scope, Exit.void));
    },
    writeChanges: () => runtime.runPromise(checkpoint.writeChanges),
    settled: () => runtime.runPromise(checkpoint.settled),
    [Symbol.dispose]: () => runtime.runSync(runtime.disposeEffect),
    [Symbol.asyncDispose]: () => runtime.dispose(),
  };
}

const PROBE_SQL = "PRAGMA journal_mode";
const CHECKPOINT_SQL = "PRAGMA wal_checkpoint(PASSIVE)";
const MANUAL_CHECKPOINT_SQL = "PRAGMA wal_checkpoint(TRUNCATE)";

const WAL_CHECKPOINT_PREF = "extensions.zotlit.wal-checkpoint";

let statements: string[];
let observer: { notify: _ZoteroTypes.Notifier.Notify } | undefined;
let registeredTypes: _ZoteroTypes.Notifier.Type[] | undefined;
let unregistered: number[];
let checkpointFails: boolean;
let checkpointBusy: boolean;
let incompleteCheckpoints: (Error | { busy: number; checkpointed: number })[];
let checkpointGate: PromiseWithResolvers<void> | undefined;
let prefStore: Map<string, boolean | string | number>;
const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));

const OBSERVER_ID = 42;

function stubZotero(journalMode: string | undefined): void {
  statements = [];
  observer = undefined;
  registeredTypes = undefined;
  unregistered = [];
  checkpointFails = false;
  checkpointBusy = false;
  incompleteCheckpoints = [];
  checkpointGate = undefined;
  prefStore = new Map();
  fetch.mockClear();
  vi.stubGlobal("fetch", fetch);

  (globalThis as { Zotero?: unknown }).Zotero = {
    debug() {},
    DB: {
      queryAsync(sql: string) {
        statements.push(sql);
        if (sql === PROBE_SQL) {
          return journalMode === undefined
            ? Promise.reject(new Error("probe failed"))
            : Promise.resolve([{ journal_mode: journalMode }]);
        }
        if (checkpointFails) {
          return Promise.reject(new Error("checkpoint failed"));
        }
        if (sql === MANUAL_CHECKPOINT_SQL) {
          return Promise.resolve([
            { busy: checkpointBusy ? 1 : 0, log: 0, checkpointed: 0 },
          ]);
        }
        const incomplete = incompleteCheckpoints.shift();
        if (incomplete instanceof Error) return Promise.reject(incomplete);
        const row = [{ busy: 0, log: 12, checkpointed: 12, ...incomplete }];
        if (checkpointGate) return checkpointGate.promise.then(() => row);
        return Promise.resolve(row);
      },
    },
    Notifier: {
      registerObserver(
        ref: { notify: _ZoteroTypes.Notifier.Notify },
        types: _ZoteroTypes.Notifier.Type[],
      ) {
        observer = ref;
        registeredTypes = types;
        return OBSERVER_ID;
      },
      unregisterObserver(id: number) {
        unregistered.push(id);
      },
    },
    Prefs: {
      get(key: string) {
        return prefStore.get(key);
      },
      registerObserver: () => Symbol("pref observer"),
      unregisterObserver() {},
      set(key: string, value: boolean | string | number) {
        prefStore.set(key, value);
      },
    },
  };
}

function emitNotifierEvent(): void {
  expect(observer).toBeDefined();
  void observer?.notify("modify", "item", [1], {});
}

const checkpoints = () => statements.filter((sql) => sql === CHECKPOINT_SQL);
const manualCheckpoints = () =>
  statements.filter((sql) => sql === MANUAL_CHECKPOINT_SQL);

let records: LogRecord[];

const recordsAt = (level: LogRecord["level"]) =>
  records.filter((record) => record.level === level);

let capture: Disposable;

beforeAll(() => {
  records = [];
  capture = replaceLogSink((record) => {
    records.push(record);
  });
});

afterAll(() => capture[Symbol.dispose]());

beforeEach(() => {
  applicationBlur.callback = undefined;
  applicationBlur.disposed = false;
  applicationBlur.registered = false;
  records = [];
  vi.useFakeTimers();
  stubZotero("wal");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (globalThis as { Zotero?: unknown }).Zotero;
});

describe("registerFreshness", () => {
  describe("probe-gated checkpoint activation", () => {
    it("keeps checkpoints inactive on a rollback-journal database", async () => {
      stubZotero("delete");
      await using handle = await registerFreshness(registerBlur);
      expect(observer).toBeUndefined();
      expect(applicationBlur.registered).toBe(false);
      expect(handle.status()).toEqual({
        active: false,
        reason: "not-wal",
        lastRun: null,
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(checkpoints()).toHaveLength(0);
      expect(recordsAt("debug")).toContainEqual(
        expect.objectContaining({
          properties: objectContaining({ journalMode: "delete" }),
        }),
      );
    });

    it("keeps checkpoints inactive when the probe rejects", async () => {
      stubZotero(undefined);
      await using handle = await registerFreshness(registerBlur);
      expect(observer).toBeUndefined();
      expect(handle.status()).toEqual({
        active: false,
        reason: "probe-failed",
        lastRun: null,
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(checkpoints()).toHaveLength(0);
    });
  });

  it("triggers on every write-bearing notifier type", async () => {
    await using _handle = await registerFreshness(registerBlur);
    expect(registeredTypes).toEqual([
      "item",
      "item-tag",
      "tag",
      "collection",
      "collection-item",
      "trash",
      "group",
    ]);
  });

  describe("notify", () => {
    it("sends no request after a checkpoint", async () => {
      await using handle = await registerFreshness(registerBlur);
      emitNotifierEvent();
      await vi.advanceTimersByTimeAsync(500);
      await handle.settled();

      expect(checkpoints()).toHaveLength(1);
      expect(fetch).not.toHaveBeenCalled();
    });

    it("sends no request after a manual checkpoint", async () => {
      await using handle = await registerFreshness(registerBlur);

      await expect(handle.writeNow()).resolves.toBe("done");

      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it("writes at once for a change that Obsidian reads next", async () => {
    await using handle = await registerFreshness(registerBlur);
    await handle.writeChanges();
    expect(checkpoints()).toHaveLength(1);

    prefStore.set(WAL_CHECKPOINT_PREF, false);
    await handle.writeChanges();
    expect(checkpoints()).toHaveLength(1);
  });

  it("writes a change that Obsidian reads next again until the database file has it", async () => {
    await using handle = await registerFreshness(registerBlur);
    incompleteCheckpoints = [
      new Error("database table is locked"),
      { busy: 1, checkpointed: 0 },
      { busy: 0, checkpointed: 7 },
    ];
    let ended = false;
    const writing = handle.writeChanges().then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(599);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await writing;
    expect(checkpoints()).toHaveLength(4);
  });

  it("stops to write a change after half a minute", async () => {
    await using handle = await registerFreshness(registerBlur);
    checkpointFails = true;
    const writing = handle.writeChanges();
    await vi.advanceTimersByTimeAsync(30_000);
    await writing;
    const attempts = checkpoints().length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(checkpoints()).toHaveLength(attempts);
  });

  describe("settled", () => {
    it("settles once the running checkpoint has finished", async () => {
      await using handle = await registerFreshness(registerBlur);
      checkpointGate = Promise.withResolvers<void>();
      emitNotifierEvent();
      await vi.advanceTimersByTimeAsync(500);
      const settled = handle.settled().then(() => handle.status().lastRun);

      checkpointGate.resolve();

      expect(await settled).toEqual({ at: anyOf(Date), result: "done" });
    });

    it("settles at once when no pipeline run has started", async () => {
      await using handle = await registerFreshness(registerBlur);

      await handle.settled();

      expect(checkpoints()).toHaveLength(0);
    });
  });

  it("accelerates a pending pipeline run on Application Blur", async () => {
    await using handle = await registerFreshness(registerBlur);
    emitNotifierEvent();
    await vi.advanceTimersByTimeAsync(200);

    expect(applicationBlur.callback).toBeDefined();
    applicationBlur.callback?.();
    await handle.settled();
    expect(checkpoints()).toHaveLength(1);
    expect(
      recordsAt("debug").some(
        (record) =>
          String(record.message) ===
          "accelerated freshness pipeline on application blur",
      ),
    ).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(checkpoints()).toHaveLength(1);
  });

  it("does nothing on Application Blur when no run is pending", async () => {
    await using _handle = await registerFreshness(registerBlur);

    applicationBlur.callback?.();
    await vi.runAllTimersAsync();

    expect(checkpoints()).toHaveLength(0);
  });

  it("honors the checkpoint preference during Application Blur", async () => {
    await using handle = await registerFreshness(registerBlur);
    prefStore.set(WAL_CHECKPOINT_PREF, false);
    emitNotifierEvent();

    applicationBlur.callback?.();
    await handle.settled();

    expect(checkpoints()).toHaveLength(0);
  });

  it("coalesces a burst into one run 500 ms after the last event", async () => {
    vi.setSystemTime("2026-08-20T08:00:00Z");
    await using handle = await registerFreshness(registerBlur);
    for (let i = 0; i < 5; i++) {
      emitNotifierEvent();
      await vi.advanceTimersByTimeAsync(200);
    }
    await vi.advanceTimersByTimeAsync(299);
    expect(checkpoints()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(checkpoints()).toHaveLength(1);
    expect(recordsAt("debug")).toContainEqual(
      expect.objectContaining({
        properties: objectContaining({
          busy: 0,
          log: 12,
          checkpointed: 12,
        }),
      }),
    );
    expect(handle.status()).toEqual({
      active: true,
      automaticEnabled: true,
      lastRun: {
        at: new Date("2026-08-20T08:00:01.300Z"),
        result: "done",
      },
    });
  });

  it("runs at the ten second max wait during sustained write activity", async () => {
    await using _handle = await registerFreshness(registerBlur);
    for (let elapsed = 0; elapsed < 9_750; elapsed += 250) {
      emitNotifierEvent();
      await vi.advanceTimersByTimeAsync(250);
    }
    emitNotifierEvent();
    await vi.advanceTimersByTimeAsync(249);
    expect(checkpoints()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(checkpoints()).toHaveLength(1);

    for (let i = 0; i < 4; i++) {
      emitNotifierEvent();
      await vi.advanceTimersByTimeAsync(250);
    }
    expect(checkpoints()).toHaveLength(1);
  });

  it("reads the pref at checkpoint time", async () => {
    await using _handle = await registerFreshness(registerBlur);
    prefStore.set(WAL_CHECKPOINT_PREF, false);
    emitNotifierEvent();
    await vi.advanceTimersByTimeAsync(500);
    expect(checkpoints()).toHaveLength(0);
    expect(recordsAt("debug")).toContainEqual(
      expect.objectContaining({
        properties: objectContaining({ pref: WAL_CHECKPOINT_PREF }),
      }),
    );

    prefStore.set(WAL_CHECKPOINT_PREF, true);
    emitNotifierEvent();
    await vi.advanceTimersByTimeAsync(500);
    expect(checkpoints()).toHaveLength(1);
  });

  describe("writeNow", () => {
    it("truncates the wal when the automatic preference is off", async () => {
      vi.setSystemTime("2026-08-20T08:00:00Z");
      await using handle = await registerFreshness(registerBlur);
      prefStore.set(WAL_CHECKPOINT_PREF, false);

      await expect(handle.writeNow()).resolves.toBe("done");

      expect(manualCheckpoints()).toHaveLength(1);
      expect(handle.status()).toEqual({
        active: true,
        automaticEnabled: false,
        lastRun: {
          at: new Date("2026-08-20T08:00:00Z"),
          result: "done",
        },
      });
    });

    it("reports when another database user prevents truncation", async () => {
      await using handle = await registerFreshness(registerBlur);
      checkpointBusy = true;

      await expect(handle.writeNow()).resolves.toBe("in-use");
      expect(manualCheckpoints()).toHaveLength(1);
      expect(handle.status().lastRun).toBeNull();
    });

    it("leaves an earlier failure standing when the database is busy", async () => {
      await using handle = await registerFreshness(registerBlur);
      checkpointFails = true;
      await handle.writeNow();
      expect(handle.status().lastRun).toEqual({
        at: anyOf(Date),
        result: "failed",
      });

      checkpointFails = false;
      checkpointBusy = true;
      await expect(handle.writeNow()).resolves.toBe("in-use");

      expect(handle.status().lastRun).toEqual({
        at: anyOf(Date),
        result: "failed",
      });
    });

    it("records and reports a failed manual write", async () => {
      await using handle = await registerFreshness(registerBlur);
      checkpointFails = true;

      await expect(handle.writeNow()).resolves.toBe("failed");

      expect(handle.status()).toEqual({
        active: true,
        automaticEnabled: true,
        lastRun: { at: anyOf(Date), result: "failed" },
      });
      expect(recordsAt("warning")).toContainEqual(
        expect.objectContaining({
          message: ["manual wal checkpoint failed"],
          properties: objectContaining({ error: anyOf(Error) }),
        }),
      );
    });

    it("is unavailable when the database has no wal", async () => {
      stubZotero("delete");
      await using handle = await registerFreshness(registerBlur);

      await expect(handle.writeNow()).resolves.toBe("unavailable");
      expect(manualCheckpoints()).toHaveLength(0);
    });
  });

  describe("onChange", () => {
    it("reports every checkpoint attempt, automatic and manual", async () => {
      await using handle = await registerFreshness(registerBlur);
      const listener = vi.fn();
      handle.onChange(listener);

      emitNotifierEvent();
      await vi.advanceTimersByTimeAsync(500);
      expect(listener).toHaveBeenCalledTimes(1);

      await handle.writeNow();
      expect(listener).toHaveBeenCalledTimes(2);

      checkpointFails = true;
      await handle.writeNow();
      expect(listener).toHaveBeenCalledTimes(3);
    });

    it("stays quiet when the preference skips the checkpoint", async () => {
      await using handle = await registerFreshness(registerBlur);
      const listener = vi.fn();
      handle.onChange(listener);
      prefStore.set(WAL_CHECKPOINT_PREF, false);

      emitNotifierEvent();
      await vi.advanceTimersByTimeAsync(500);

      expect(listener).not.toHaveBeenCalled();
    });

    it("stops reporting once the subscription is torn down", async () => {
      await using handle = await registerFreshness(registerBlur);
      const listener = vi.fn();
      handle.onChange(listener)();

      await handle.writeNow();

      expect(listener).not.toHaveBeenCalled();
    });

    it("keeps a throwing listener out of the checkpoint outcome", async () => {
      await using handle = await registerFreshness(registerBlur);
      handle.onChange(() => {
        throw new Error("repaint failed");
      });

      await expect(handle.writeNow()).resolves.toBe("done");
      expect(handle.status().lastRun).toEqual({
        at: anyOf(Date),
        result: "done",
      });
      expect(recordsAt("warning")).toContainEqual(
        expect.objectContaining({
          message: ["wal checkpoint status listener failed"],
        }),
      );
    });

    it("never reports on a database with no wal", async () => {
      stubZotero("delete");
      await using handle = await registerFreshness(registerBlur);
      const listener = vi.fn();
      const unsubscribe = handle.onChange(listener);

      await handle.writeNow();

      expect(listener).not.toHaveBeenCalled();
      expect(() => unsubscribe()).not.toThrow();
    });
  });

  it("stays armed after a failed checkpoint", async () => {
    vi.setSystemTime("2026-08-20T08:00:00Z");
    await using handle = await registerFreshness(registerBlur);
    checkpointFails = true;
    emitNotifierEvent();
    await vi.advanceTimersByTimeAsync(500);
    expect(checkpoints()).toHaveLength(1);
    const [warning] = recordsAt("warning");
    expect(warning?.properties.error).toBeInstanceOf(Error);
    expect(warning?.properties.error).toHaveProperty(
      "message",
      "checkpoint failed",
    );
    expect(handle.status()).toEqual({
      active: true,
      automaticEnabled: true,
      lastRun: {
        at: new Date("2026-08-20T08:00:00.500Z"),
        result: "failed",
      },
    });

    checkpointFails = false;
    emitNotifierEvent();
    await vi.advanceTimersByTimeAsync(500);
    expect(checkpoints()).toHaveLength(2);
  });

  it("unregisters and drops pending work on dispose", async () => {
    const handle = await registerFreshness(registerBlur);
    emitNotifierEvent();
    handle[Symbol.dispose]();
    expect(unregistered).toEqual([OBSERVER_ID]);
    expect(applicationBlur.disposed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(checkpoints()).toHaveLength(0);
  });
});
