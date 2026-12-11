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

import {
  clearLogFile,
  LOG_FILE_KEPT_BYTES,
  LOG_FILE_MAX_BYTES,
  openVaultFileSink,
} from "./vault-sink.ts";

function makeAdapter(
  append?: (data: string) => Promise<void>,
  initial?: string,
) {
  const appendCalls: string[] = [];
  const file = { text: initial };
  const adapter = stubService<DataAdapter>("Adapter", {
    stat: async () =>
      file.text === undefined
        ? null
        : {
            type: "file",
            ctime: 0,
            mtime: 0,
            size: new TextEncoder().encode(file.text).length,
          },
    read: async () => {
      if (file.text === undefined) throw new Error("ENOENT");
      return file.text;
    },
    write: async (_path, data) => {
      file.text = data;
    },
    append:
      append === undefined
        ? async (_path, data) => {
            appendCalls.push(data);
            file.text = (file.text ?? "") + data;
          }
        : (_path, data) => append(data),
  });
  return { adapter, appendCalls, file };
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
        stat: (path) => adapter.stat(path),
        read: (path) => adapter.read(path),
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
          stat: () => Promise.reject(denied),
          read: async () => "",
          write: async () => {},
          append: async () => {},
        },
        "log.jsonl",
      ).pipe(Effect.asVoid, Effect.flip);
      expect(error).toMatchObject({ _tag: "LogFileError", cause: denied });
    }).pipe(Effect.scoped),
  );

  it.effect("creates an empty file when there is none", () =>
    Effect.gen(function* () {
      const { adapter, file } = makeAdapter();
      yield* openFileLogging(adapter);
      expect(file.text).toBe("");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the records already in the file on open", () =>
    Effect.gen(function* () {
      const old = '{"message":"before restart"}\n';
      const { adapter, file } = makeAdapter(undefined, old);
      const sink = yield* openFileLogging(adapter);

      yield* Effect.logInfo("after restart");
      yield* sink.close;

      expect(file.text?.startsWith(old)).toBe(true);
      expect(file.text).toContain('"message":"after restart"');
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the newest whole records once the file passes its cap", () =>
    Effect.gen(function* () {
      const line = (n: number) =>
        `${JSON.stringify({ message: `old ${n}`, pad: "x".repeat(1000) })}\n`;
      let old = "";
      for (let n = 0; old.length < LOG_FILE_MAX_BYTES; n++) old += line(n);
      const { adapter, file } = makeAdapter(undefined, old);
      const sink = yield* openFileLogging(adapter);

      yield* Effect.logInfo("newest");
      yield* sink.close;

      const kept = file.text ?? "";
      const size = new TextEncoder().encode(kept).length;
      expect(size).toBeLessThanOrEqual(LOG_FILE_KEPT_BYTES);
      expect(size).toBeGreaterThan(LOG_FILE_KEPT_BYTES - line(0).length * 2);
      const lines = kept.split("\n").filter((text) => text.length > 0);
      const messages = lines.map(
        (text) => (JSON.parse(text) as { message: string }).message,
      );
      expect(messages.at(-1)).toBe("newest");
      expect(messages).not.toContain("old 0");
      expect(old.endsWith(`${lines.at(-2)!}\n`)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps every record written after a clear below its cap", () =>
    Effect.gen(function* () {
      const { adapter, file } = makeAdapter(
        undefined,
        "x".repeat(LOG_FILE_MAX_BYTES - 1),
      );
      const sink = yield* openFileLogging(adapter);
      yield* clearLogFile(adapter, "log.jsonl");

      const pad = "x".repeat(1000);
      const count = Math.ceil((LOG_FILE_KEPT_BYTES * 1.5) / pad.length);
      for (let n = 0; n < count; n++)
        yield* Effect.logInfo(`after clear ${n}`).pipe(
          Effect.annotateLogs({ pad }),
        );
      yield* sink.close;

      const lines = (file.text ?? "").split("\n").filter(Boolean);
      expect(lines).toHaveLength(count);
      expect(lines[0]).toContain('"message":"after clear 0"');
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
