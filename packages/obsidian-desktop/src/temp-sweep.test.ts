import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import type { FileSystem } from "effect";
import { Cause, Duration, Effect, Exit, Fiber, PlatformError } from "effect";
import { TestClock } from "effect/testing";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect } from "vitest";

import type { CapturedLogRecord } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import {
  anything,
  objectContaining,
} from "@zotlit/shared/__fixtures__/matchers";

import type { TempSweepOptions } from "./temp-sweep.ts";
import {
  isOlderThan,
  isProcessLive,
  sweepTempDirectory,
} from "./temp-sweep.ts";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "zotlit-temp-sweep-"));
});

afterEach(async () => {
  for (const name of await readdir(directory)) {
    await chmod(join(directory, name), 0o700).catch(() => undefined);
  }
  await rm(directory, { recursive: true, force: true });
});

const names = Effect.promise(async () => (await readdir(directory)).sort());

const write = (name: string) =>
  Effect.promise(() => writeFile(join(directory, name), "x"));

const denied = PlatformError.systemError({
  _tag: "PermissionDenied",
  module: "FileSystem",
  method: "stat",
});

const CATEGORY = ["zotlit", "obsidian", "temp-sweep"];

const logsOf = Effect.fnUntraced(function* (
  sweepOptions: TempSweepOptions<never>,
) {
  using logs = captureLogRecords();
  yield* sweepTempDirectory(sweepOptions);
  return logs.records;
});

const interruptedLogsOf = Effect.fnUntraced(function* (
  sweepOptions: TempSweepOptions<never>,
  { early = false }: { early?: boolean } = {},
) {
  using logs = captureLogRecords();
  const run = yield* Effect.forkChild(sweepTempDirectory(sweepOptions), {
    startImmediately: false,
  });
  if (early) run.interruptUnsafe();
  return { records: logs.records, exit: yield* Fiber.await(run) };
});

const onDisk = <A, E>(self: Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.provide(self, NodeFileSystem.layer);

const byPath = (records: readonly CapturedLogRecord[]) =>
  records
    .toSorted((a, b) =>
      String(a.properties["path"]).localeCompare(String(b.properties["path"])),
    )
    .map(({ level, properties }) => [level, properties["path"]]);

describe("sweepTempDirectory", () => {
  it.effect("removes only the entries the residue rule claims", () =>
    onDisk(
      Effect.gen(function* () {
        yield* write("keep");
        yield* write("drop");
        yield* Effect.promise(() => mkdir(join(directory, "drop-dir")));
        yield* write(join("drop-dir", "nested"));
        yield* sweepTempDirectory({
          directory,
          kind: "test entry",
          isResidue: (name, path) =>
            Effect.succeed(
              name.startsWith("drop") && path === join(directory, name),
            ),
        });
        const namesResult = yield* names;
        expect(namesResult).toEqual(["keep"]);
      }),
    ),
  );

  it.effect("logs nothing for a directory that does not exist", () =>
    onDisk(
      Effect.gen(function* () {
        const records = yield* logsOf({
          directory: join(directory, "absent"),
          kind: "test entry",
          isResidue: () => Effect.succeed(true),
        });
        expect(records).toEqual([]);
      }),
    ),
  );

  it.effect("logs nothing when interrupted before or during the walk", () =>
    onDisk(
      Effect.gen(function* () {
        yield* write("drop");
        yield* write("other");
        const before = yield* interruptedLogsOf(
          {
            directory,
            kind: "test entry",
            isResidue: () => Effect.succeed(true),
          },
          { early: true },
        );
        const during = yield* interruptedLogsOf({
          directory,
          kind: "test entry",
          isResidue: () => Effect.interrupt,
        });
        for (const { records, exit } of [before, during]) {
          expect(records).toEqual([]);
          expect(
            Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
          ).toBe(true);
        }
        const namesResult = yield* names;
        expect(namesResult).toEqual(["drop", "other"]);
      }),
    ),
  );

  it.effect(
    "logs each reaped entry at debug under the temp-sweep category",
    () =>
      onDisk(
        Effect.gen(function* () {
          yield* write("drop");
          const records = yield* logsOf({
            directory,
            kind: "test entry",
            isResidue: () => Effect.succeed(true),
          });
          expect(records).toEqual([
            objectContaining({
              level: "debug",
              rawMessage: "Reaped a stale ZotLit temp entry",
              category: CATEGORY,
              properties: {
                path: join(directory, "drop"),
                kind: "test entry",
              },
            }),
          ]);
        }),
      ),
  );

  it.effect(
    "warns for an entry the residue rule fails on and keeps walking",
    () =>
      onDisk(
        Effect.gen(function* () {
          yield* write("a-unreadable");
          yield* write("b-drop");
          const records = yield* logsOf({
            directory,
            kind: "test entry",
            isResidue: (name) =>
              name === "a-unreadable"
                ? Effect.fail(denied)
                : Effect.succeed(true),
          });
          expect(byPath(records)).toEqual([
            ["warning", join(directory, "a-unreadable")],
            ["debug", join(directory, "b-drop")],
          ]);
          expect(
            records.find(({ level }) => level === "warning"),
          ).toMatchObject({
            rawMessage: "Failed to check a ZotLit temp entry",
            category: CATEGORY,
          });
          const namesResult = yield* names;
          expect(namesResult).toEqual(["a-unreadable"]);
        }),
      ),
  );

  it.effect("warns once when the path is not a directory", () =>
    onDisk(
      Effect.gen(function* () {
        const file = join(directory, "file");
        yield* write("file");
        const records = yield* logsOf({
          directory: file,
          kind: "test entry",
          isResidue: () => Effect.succeed(true),
        });
        expect(records).toEqual([
          objectContaining({
            level: "warning",
            rawMessage: "Failed to sweep a ZotLit temp directory",
            category: CATEGORY,
            properties: {
              directory: file,
              kind: "test entry",
              error: anything(),
            },
          }),
        ]);
      }),
    ),
  );

  it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "logs a failed removal and keeps walking",
    () =>
      onDisk(
        Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await writeFile(join(directory, "a-drop"), "x");
            await mkdir(join(directory, "b-locked"));
            await writeFile(join(directory, "b-locked", "inner"), "x");
            await chmod(join(directory, "b-locked"), 0o500);
            await writeFile(join(directory, "c-drop"), "x");
          });
          const records = yield* logsOf({
            directory,
            kind: "test entry",
            isResidue: () => Effect.succeed(true),
          });
          expect(byPath(records)).toEqual([
            ["debug", join(directory, "a-drop")],
            ["warning", join(directory, "b-locked")],
            ["debug", join(directory, "c-drop")],
          ]);
          expect(
            records.find(({ level }) => level === "warning")?.rawMessage,
          ).toBe("Failed to reap a stale ZotLit temp entry");
          const namesResult = yield* names;
          expect(namesResult).toEqual(["b-locked"]);
        }),
      ),
  );
});

describe("isOlderThan", () => {
  const STAMP = 1_000_000;

  it.effect("ages an entry from its mtime against the Clock", () =>
    onDisk(
      Effect.gen(function* () {
        const path = join(directory, "entry");
        yield* write("entry");
        yield* Effect.promise(() => utimes(path, STAMP, STAMP));
        yield* TestClock.setTime(STAMP * 1000);
        yield* TestClock.adjust(Duration.hours(2));
        const isOlderThanResult = yield* isOlderThan(path, Duration.hours(1));
        expect(isOlderThanResult).toBe(true);
        const olderThanThreeHours = yield* isOlderThan(path, Duration.hours(3));
        expect(olderThanThreeHours).toBe(false);
      }),
    ),
  );

  it.effect("calls an entry that vanished not older than anything", () =>
    onDisk(
      Effect.gen(function* () {
        const isOlderThanResult = yield* isOlderThan(
          join(directory, "gone"),
          Duration.zero,
        );
        expect(isOlderThanResult).toBe(false);
      }),
    ),
  );
});

describe("isProcessLive", () => {
  it.effect("calls this process and its parent live", () =>
    Effect.gen(function* () {
      const isProcessLiveResult = yield* isProcessLive(process.pid);
      expect(isProcessLiveResult).toBe(true);
      const parentLive = yield* isProcessLive(process.ppid);
      expect(parentLive).toBe(true);
    }),
  );

  it.effect("calls a process id that no process holds not live", () =>
    Effect.gen(function* () {
      const isProcessLiveResult = yield* isProcessLive(4_194_305);
      expect(isProcessLiveResult).toBe(false);
    }),
  );
});
