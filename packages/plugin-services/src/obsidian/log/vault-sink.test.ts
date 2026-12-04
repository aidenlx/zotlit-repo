import { it } from "@effect/vitest";
import {
  Clock,
  Effect,
  Exit,
  Queue,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock, TestConsole } from "effect/testing";
import type { DataAdapter } from "obsidian";
import { describe, expect, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  currentLogOutputs,
  setLogOutputs,
} from "@zotlit/plugin-kernel/effect-log.ts";

import { openVaultFileSink } from "./vault-sink.ts";

function makeAdapter(append?: (data: string) => Promise<void>) {
  const writeCalls: string[] = [];
  const appendCalls: string[] = [];
  const adapter = stubService<DataAdapter>("Adapter", {
    write: async (_path, data) => {
      writeCalls.push(data);
    },
    append:
      append === undefined
        ? async (_path, data) => {
            appendCalls.push(data);
          }
        : (_path, data) => append(data),
  });
  return { adapter, writeCalls, appendCalls };
}

const reach = (count: SubscriptionRef.SubscriptionRef<number>, n: number) =>
  SubscriptionRef.changes(count).pipe(
    Stream.filter((value) => value >= n),
    Stream.take(1),
    Stream.runDrain,
  );

const openFileLogging = (adapter: DataAdapter) =>
  Effect.gen(function* () {
    const appends = yield* Queue.unbounded<void>();
    const windows = yield* SubscriptionRef.make(0);
    const clock = yield* Clock.Clock;
    const sleep = clock.sleep.bind(clock);
    const sleepSpy = vi.spyOn(clock, "sleep").mockImplementation((duration) =>
      Effect.andThen(
        SubscriptionRef.update(windows, (n) => n + 1),
        sleep(duration),
      ),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => sleepSpy.mockRestore()));
    const scope = yield* Scope.make();
    const sink = yield* openVaultFileSink(
      {
        write: (path, data) => adapter.write(path, data),
        append: (path, data) =>
          adapter
            .append(path, data)
            .finally(() => Queue.offerUnsafe(appends, undefined)),
      },
      "log.jsonl",
    ).pipe(Scope.provide(scope));
    const previous = currentLogOutputs();
    setLogOutputs({ level: "trace", sinks: [sink] });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => setLogOutputs(previous)),
    );
    return {
      close: Scope.close(scope, Exit.void),
      appended: Queue.take(appends),
      armed: (n: number) => reach(windows, n),
    };
  });

describe("openVaultFileSink", () => {
  it.effect("fails with a LogFileError when the file cannot be opened", () =>
    Effect.gen(function* () {
      const denied = new Error("EACCES: permission denied");
      const error = yield* openVaultFileSink(
        {
          write: () => Promise.reject(denied),
          append: async () => {},
        },
        "log.jsonl",
      ).pipe(Effect.asVoid, Effect.flip);
      expect(error).toMatchObject({ _tag: "LogFileError", cause: denied });
    }).pipe(Effect.scoped),
  );

  it.effect("truncates the file on open", () =>
    Effect.gen(function* () {
      const { adapter, writeCalls } = makeAdapter();
      yield* openFileLogging(adapter);
      expect(writeCalls).toEqual([""]);
    }).pipe(Effect.scoped),
  );

  it.effect("buffers records and appends them once a second", () =>
    Effect.gen(function* () {
      const { adapter, appendCalls } = makeAdapter();
      const file = yield* openFileLogging(adapter);

      yield* Effect.logInfo("a");
      yield* Effect.logInfo("b");
      expect(appendCalls).toHaveLength(0);

      yield* file.armed(1);
      yield* TestClock.adjust("1 second");
      yield* file.appended;
      expect(appendCalls).toHaveLength(1);
      expect(appendCalls[0]).toContain('"message":"a"');
      expect(appendCalls[0]).toContain('"message":"b"');
      expect(appendCalls[0]?.endsWith("\n")).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("drains pending records when its scope closes", () =>
    Effect.gen(function* () {
      const { adapter, appendCalls } = makeAdapter();
      const file = yield* openFileLogging(adapter);

      yield* Effect.logInfo("only");
      yield* file.close;

      expect(appendCalls).toHaveLength(1);
      expect(appendCalls[0]).toContain('"message":"only"');
    }).pipe(Effect.scoped),
  );

  it.effect(
    "reports a failed append and appends the next records on a later tick",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const appended: string[] = [];
        const { adapter } = makeAdapter(async (data) => {
          calls += 1;
          if (calls === 1) throw new Error("disk full");
          appended.push(data);
        });
        const file = yield* openFileLogging(adapter);

        yield* Effect.logInfo("a");
        yield* file.armed(1);
        yield* TestClock.adjust("1 second");
        yield* file.appended;
        yield* file.armed(2);
        const errorLines = yield* TestConsole.errorLines;
        expect(errorLines).toContain("Failed to write to plugin log file");

        yield* Effect.logInfo("b");
        yield* TestClock.adjust("1 second");
        yield* file.appended;
        expect(appended).toContainEqual(expect.stringContaining('"b"'));
      }).pipe(Effect.scoped),
  );
});
