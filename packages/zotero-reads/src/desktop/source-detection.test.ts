import type { Writer } from "#__fixtures__/zotero-writer-process.ts";
import type { WriterCommand, WriterForm } from "#__fixtures__/zotero-writer.ts";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";

import type { SourceFingerprint } from "./read-source.ts";
import {
  prepareRead,
  snapshotSource,
  sourceFingerprintsEqual,
} from "./read-source.ts";

import { startWriter } from "#__fixtures__/zotero-writer-process.ts";

const WRITES = 200;
const COPY_COMMITS = 50;

function masked(fingerprint: SourceFingerprint): SourceFingerprint {
  const { main, journal } = fingerprint;
  return {
    ...fingerprint,
    main: main.exists ? { ...main, mtimeNs: 0n, ctimeNs: 0n } : main,
    journal:
      journal.state === "active" || journal.state === "inactive"
        ? { ...journal, mtimeNs: 0n, ctimeNs: 0n }
        : journal,
  };
}

function withoutJournalDigest(
  fingerprint: SourceFingerprint,
): SourceFingerprint {
  const { journal } = fingerprint;
  return journal.state === "active" || journal.state === "inactive"
    ? { ...fingerprint, journal: { ...journal, prefixDigest: "" } }
    : fingerprint;
}

function fields(fingerprint: SourceFingerprint): Record<string, string> {
  const { main, wal, journal } = fingerprint;
  return {
    ...(main.exists
      ? {
          "main.ino": String(main.ino),
          "main.size": String(main.size),
          "main.mtime": String(main.mtimeNs),
          "main.ctime": String(main.ctimeNs),
          "main.header": main.header.toString("hex"),
        }
      : { "main.exists": "false" }),
    "wal.state": wal.state,
    ...(wal.state === "present" && {
      "wal.size": String(wal.size),
      "wal.digest": wal.digest,
    }),
    "journal.state": journal.state,
    ...((journal.state === "active" || journal.state === "inactive") && {
      "journal.size": String(journal.size),
      "journal.times": `${journal.mtimeNs}/${journal.ctimeNs}`,
      "journal.digest": journal.prefixDigest,
    }),
  };
}

const changedFields = (a: SourceFingerprint, b: SourceFingerprint) => {
  const before = fields(a);
  const after = fields(b);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => before[key] !== after[key])
    .join(",");
};

function plan(form: WriterForm): WriterCommand[] {
  const mixed: WriterCommand[] =
    form === "zotero10"
      ? [
          { op: "grow" },
          { op: "delete" },
          { op: "checkpoint", mode: "PASSIVE" },
          { op: "update" },
          { op: "checkpoint", mode: "TRUNCATE" },
          { op: "update" },
        ]
      : [{ op: "grow" }, { op: "delete" }];
  const commands: WriterCommand[] = [];
  let writes = 0;
  while (writes < WRITES) {
    const block: WriterCommand[] =
      writes % 20 === 10 ? mixed : [{ op: "update" }];
    for (const command of block) {
      if (writes >= WRITES) break;
      commands.push(command);
      if (command.op !== "checkpoint") writes += 1;
    }
  }
  return commands;
}

function lastSequence(path: string): number {
  using clone = new DatabaseSync(path, { readOnly: true });
  expect(clone.prepare("PRAGMA quick_check").get()).toEqual({
    quick_check: "ok",
  });
  const row = clone.prepare("SELECT sequence FROM commits WHERE id = 1").get();
  return Number((row as { sequence: string }).sequence.slice(0, 12));
}

async function report(form: WriterForm, part: string, value: unknown) {
  const line = JSON.stringify({ form, part, value });
  const target = process.env.ZOTLIT_DETECTION_REPORT;
  if (target) await writeFile(target, `${line}\n`, { flag: "a" });
}

let dir: string;
let dbPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "zotlit-source-detection-"));
  dbPath = join(dir, "zotero.sqlite");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const heldWriter = (form: WriterForm) =>
  Effect.acquireRelease(
    Effect.promise(() => startWriter(dbPath, form)),
    (writer) => Effect.promise(() => writer.close()),
  );

const send = (writer: Writer, command: WriterCommand) =>
  Effect.promise(() => writer.send(command));

const cloneSequence = (
  mode: "copy" | "reflink",
  fileSystem = layerNodeFileSystemWith(() => ({})),
) =>
  Effect.scoped(
    Effect.map(prepareRead(mode, dbPath), (read) => lastSequence(read.path)),
  ).pipe(Effect.provide(fileSystem), TestClock.withLive);

describe.each<WriterForm>(["zotero9", "zotero10"])(
  "change detection of a %s database",
  (form) => {
    it.effect(
      "sees each write at the first observation, also with the timestamps masked",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const writer = yield* heldWriter(form);
            let previous = yield* snapshotSource(dbPath);
            const missed: {
              write: number;
              masked: boolean;
              lagMs: number | null;
            }[] = [];
            const changes = new Map<string, number>();
            const mtimeSteps: bigint[] = [];
            let pathAgrees = 0;
            let seenWithoutJournalDigest = 0;
            let writes = 0;
            for (const command of plan(form)) {
              yield* send(writer, command);
              const now = yield* snapshotSource(dbPath);
              const pathStat = yield* Effect.promise(() =>
                stat(dbPath, { bigint: true }),
              );
              if (command.op === "checkpoint") {
                previous = now;
                continue;
              }
              writes += 1;
              const changed = changedFields(previous, now);
              changes.set(changed, (changes.get(changed) ?? 0) + 1);
              if (previous.main.exists && now.main.exists) {
                const step = now.main.mtimeNs - previous.main.mtimeNs;
                if (step > 0n) mtimeSteps.push(step);
                if (
                  pathStat.mtimeNs === now.main.mtimeNs &&
                  pathStat.size === now.main.size
                )
                  pathAgrees += 1;
              }
              const seen = !sourceFingerprintsEqual(previous, now);
              if (
                !sourceFingerprintsEqual(
                  withoutJournalDigest(previous),
                  withoutJournalDigest(now),
                )
              )
                seenWithoutJournalDigest += 1;
              const seenMasked = !sourceFingerprintsEqual(
                masked(previous),
                masked(now),
              );
              if (!seen || !seenMasked) {
                let lagMs: number | null = null;
                const start = performance.now();
                while (!seen && performance.now() - start < 5_000) {
                  yield* TestClock.withLive(Effect.sleep("10 millis"));
                  const later = yield* snapshotSource(dbPath);
                  if (!sourceFingerprintsEqual(previous, later)) {
                    lagMs = Math.round(performance.now() - start);
                    break;
                  }
                }
                missed.push({ write: writes, masked: seen, lagMs });
              }
              previous = now;
            }
            yield* Effect.promise(() =>
              report(form, "detection", {
                writes,
                seenWithoutJournalDigest,
                missed,
                changes: Object.fromEntries(changes),
                smallestMtimeStepNs: String(
                  mtimeSteps.reduce(
                    (a, b) => (a < b ? a : b),
                    mtimeSteps[0] ?? 0n,
                  ),
                ),
                pathStatAgrees: pathAgrees,
              }),
            );
            expect(writes).toBe(WRITES);
            expect(missed).toEqual([]);
          }),
        ),
      120_000,
    );

    it.effect(
      "clones the held database with its last commit in each Read Mode",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const writer = yield* heldWriter(form);
            let last = 0;
            for (let write = 0; write < 5; write += 1)
              last = (yield* send(writer, { op: "update" })).sequence;
            for (const mode of ["copy", "reflink"] as const) {
              const sequence = yield* cloneSequence(mode);
              expect(sequence, mode).toBe(last);
            }
          }),
        ),
      60_000,
    );

    it.effect(
      "gives a whole clone with the last commit when a commit lands during the copy",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const writer = yield* heldWriter(form);
            let pending = false;
            let last = 0;
            const fileSystem = layerNodeFileSystemWith((fs) => ({
              copyFile: (from: string, to: string) =>
                from === dbPath && pending
                  ? Effect.andThen(
                      Effect.sync(() => {
                        pending = false;
                      }),
                      Effect.all(
                        [
                          fs.copyFile(from, to),
                          send(writer, { op: "update" }).pipe(
                            Effect.map((reply) => {
                              last = reply.sequence;
                            }),
                          ),
                        ],
                        { concurrency: "unbounded", discard: true },
                      ),
                    )
                  : fs.copyFile(from, to),
            }));
            let clones = 0;
            for (let commit = 0; commit < COPY_COMMITS; commit += 1) {
              pending = true;
              const sequence = yield* cloneSequence("copy", fileSystem);
              expect(pending).toBe(false);
              expect(sequence, `commit ${commit}`).toBe(last);
              clones += 1;
            }
            yield* Effect.promise(() =>
              report(form, "commit-during-copy", { clones }),
            );
          }),
        ),
      120_000,
    );
  },
);
