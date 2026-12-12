import { Effect } from "effect";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir, readFile, mkdir, rm, writeFile } from "node:fs/promises";
import { cpus, platform, arch, loadavg } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";

import { scanCitekeyOccurrences } from "@zotlit/citations/__fixtures__/citation-index/legacy-citekey-scan.ts";
import { effectTestParseClient } from "@zotlit/citations/__fixtures__/citation-index/parse-client.ts";
import { syntheticNote } from "@zotlit/citations/__fixtures__/citation-index/scan-pipeline-note.ts";
import { createCitationIndexHarness } from "@zotlit/citations/__fixtures__/citation-index/test-harness.ts";
import type { ParseReply } from "@zotlit/citations/core/citation-parse/client.ts";
import { scanNote } from "@zotlit/citations/worker/citation-index/scan-note.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

// oxlint-disable-next-line no-restricted-imports -- this Node benchmark uses the guarded build tooling outside src.
import {
  indexBenchmarkClient,
  scanBenchmarkWorker,
} from "../../../scripts/scan-benchmark-worker.ts";

const RUNS = 15;
const SIZES = [10_000, 100_000, 1_000_000];
const SIGNAL = new AbortController().signal;
// The Obsidian app ID of the citation index harness.
const APP_ID = "test-app-id";

interface Sample {
  wallMs: number;
  mainCpuMs: number;
  mainActiveMs: number;
  workerActiveMs: number;
}

function median(samples: number[]): number {
  return samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)]!;
}

function medianOf(samples: Sample[], key: keyof Sample): number {
  return median(samples.map((sample) => sample[key]));
}

// The CPU time of this thread (the renderer's main thread in production) and its
// event-loop active time, which also counts the time the OS ran other threads.
async function measureMainThread(work: () => Promise<void>): Promise<Sample> {
  const cpu = process.threadCpuUsage();
  const loop = performance.eventLoopUtilization();
  const start = performance.now();
  await work();
  const wallMs = performance.now() - start;
  const { user, system } = process.threadCpuUsage(cpu);
  return {
    wallMs,
    mainCpuMs: (user + system) / 1000,
    mainActiveMs: performance.eventLoopUtilization(loop).active,
    workerActiveMs: 0,
  };
}

async function readNotes(
  directory: string,
  prefix = "",
): Promise<Record<string, string>> {
  const notes: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    const relative = prefix + entry.name;
    if (entry.isDirectory())
      Object.assign(notes, await readNotes(path, `${relative}/`));
    else if (entry.name.endsWith(".md"))
      notes[relative] = await readFile(path, "utf8");
  }
  return notes;
}

it("meets the host scanner and worker budgets", async () => {
  const loadAtStart = loadavg();
  const root = await getWorkspaceRoot(import.meta.dirname);
  const output = join(root, ".scratch/scan-pipeline-bench");
  await mkdir(output, { recursive: true });
  await using worker = await scanBenchmarkWorker<ParseReply>(
    "scripts/__fixtures__/scan-benchmark-root.ts",
  );
  const effectWorker = effectTestParseClient((request, signal) =>
    worker.parse(request, signal),
  );
  const cells: {
    size: number;
    dense: boolean;
    links: boolean;
    parseMs: number[];
    workerMs: number[];
    roundTripMs: number[];
    hostPostApplyMs: number[];
  }[] = [];
  for (const dense of [false, true])
    for (const links of [false, true]) {
      for (const size of SIZES) {
        const text = syntheticNote(size, dense, links);
        const expected = scanNote(text);
        expect(text.length).toBe(size);
        expect(expected.citekeys.length).toBeGreaterThan(0);
        expect(expected.citekeys.some(({ raw }) => raw === "excluded")).toBe(
          false,
        );
        expect(
          expected.annotations.some(
            ({ indexedKey }) => indexedKey === "EXCL2345",
          ),
        ).toBe(false);
        expect(expected.annotations.length > 0).toBe(links);
        const cell = {
          size,
          dense,
          links,
          parseMs: [] as number[],
          workerMs: [] as number[],
          roundTripMs: [] as number[],
          hostPostApplyMs: [] as number[],
        };
        cells.push(cell);
        for (let run = -3; run < RUNS; run++) {
          const start = performance.now();
          const record = scanNote(text);
          const elapsed = performance.now() - start;
          if (run >= 0) cell.parseMs.push(elapsed);
          expect(record.citekeys.length).toBe(expected.citekeys.length);
          if (size === 1_000_000) {
            const start = performance.now();
            const reply = await worker.parse(
              { path: "worker.md", generation: run, text },
              SIGNAL,
            );
            const elapsed = performance.now() - start;
            if (run >= 0) {
              cell.workerMs.push(worker.workerMs);
              cell.roundTripMs.push(elapsed);
            }
            assert.deepEqual(reply.record, expected);
          }
        }
        if (size === 100_000) {
          await using harness = await createCitationIndexHarness(
            { "draft.md": "" },
            { parseClient: effectWorker, notes: false },
          );
          for (let run = -3; run < RUNS; run++) {
            const citekey = `r${String(run + 4).padStart(4, "0")}`;
            const body = text.replace("[@work1]", `[@${citekey}]`);
            harness.metadataCache.change(harness.draft, body);
            const applied = await harness.index.bridge.runPromise(
              harness.index.getFileScan(harness.draft),
            );
            const elapsed =
              worker.postMs + performance.now() - worker.receivedAt;
            if (run >= 0) cell.hostPostApplyMs.push(elapsed);
            assert.equal(applied?.citekeys.length, expected.citekeys.length);
            assert.equal(applied?.citekeys[0]?.raw, citekey);
            assert.equal(
              (
                await harness.index.bridge.runPromise(
                  harness.index.getAnnotationUses("EFGH6789"),
                )
              ).length,
              expected.annotations.length,
            );
          }
        }
      }
    }

  const fixtureRoot = join(output, "fixture");
  await using production = await indexBenchmarkClient(worker.source);
  const backfill = {
    files: 0,
    characters: 0,
    trials: [] as {
      legacy: Sample[];
      worker: Sample[];
      mainCpuRatio: number;
      wallRatio: number;
    }[],
  };
  try {
    const vaultDir = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { buildFixture, getFixtureLayout } from "@zotlit/scripts/fixture";
      const layout = getFixtureLayout(process.argv[1]);
      await buildFixture(layout);
      process.stdout.write(layout.vaultDir);
    `,
        fixtureRoot,
      ],
      { cwd: join(root, "packages/scripts"), encoding: "utf8" },
    ).trim();
    const documents = await readNotes(vaultDir);
    backfill.files = Object.keys(documents).length;
    backfill.characters = Object.values(documents).reduce(
      (total, body) => total + body.length,
      0,
    );
    expect(backfill.files).toBeGreaterThan(0);
    for (let comparison = 0; comparison < 3; comparison++) {
      const trial = { legacy: [] as Sample[], worker: [] as Sample[] };
      for (let run = -3; run < RUNS; run++) {
        const modes =
          run % 2 === 0 ? ["legacy", "worker"] : ["worker", "legacy"];
        for (const mode of modes) {
          if (mode === "worker")
            await Effect.runPromise(production.client.clear(APP_ID));
          await using harness = await createCitationIndexHarness(documents, {
            notes: false,
            ...(mode === "worker" && { wrapClient: () => production.client }),
          });
          harness.vault.cachedRead = (file) =>
            readFile(join(vaultDir, file.path), "utf8");
          const thread = production.thread!;
          const threadLoop = thread.performance.eventLoopUtilization();
          const sample = await measureMainThread(async () => {
            if (mode === "legacy") {
              const scans = new Map();
              const persisted = new Map();
              let count = 0;
              for (const file of harness.vault.getMarkdownFiles()) {
                const body = await harness.vault.cachedRead(file);
                const scan = {
                  mtime: file.stat.mtime,
                  size: file.stat.size,
                  occurrences: scanCitekeyOccurrences(body),
                };
                scans.set(file.path, scan);
                persisted.set(
                  file.path,
                  structuredClone({ path: file.path, ...scan }),
                );
                if (++count % 20 === 0) await yieldToMain();
              }
              assert.equal(scans.size, backfill.files);
              assert.equal(persisted.size, backfill.files);
            } else {
              harness.workspace.layoutReady();
              await harness.index.bridge.runPromise(harness.index.whenIndexed);
            }
          });
          sample.workerActiveMs =
            thread.performance.eventLoopUtilization(threadLoop).active;
          if (run >= 0)
            trial[mode === "legacy" ? "legacy" : "worker"].push(sample);
          if (mode === "worker") {
            assert.equal(
              harness.index.bridge.runSync(harness.index.current).coverage,
              "complete",
            );
            assert.equal(harness.store.records.size, 0);
            assert.equal(
              (await Effect.runPromise(production.client.restore(APP_ID)))
                .length,
              backfill.files,
            );
          }
        }
      }
      backfill.trials.push({
        ...trial,
        mainCpuRatio:
          medianOf(trial.worker, "mainCpuMs") /
          medianOf(trial.legacy, "mainCpuMs"),
        wallRatio:
          medianOf(trial.worker, "wallMs") / medianOf(trial.legacy, "wallMs"),
      });
    }
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }

  const checks: {
    name: string;
    actual: number;
    limit: number;
    passed: boolean;
  }[] = [];
  const check = (name: string, actual: number, limit: number) =>
    checks.push({ name, actual, limit, passed: actual <= limit });
  for (const dense of [false, true])
    for (const links of [false, true]) {
      const series = cells.filter(
        (cell) => cell.dense === dense && cell.links === links,
      );
      for (let n = 1; n < series.length; n++)
        check(
          `10x size ratio: dense=${dense}, links=${links}, ${series[n]!.size}`,
          median(series[n]!.parseMs) / median(series[n - 1]!.parseMs),
          15,
        );
    }
  for (const cell of cells) {
    if (cell.workerMs.length > 0)
      check(
        `1M worker ms: dense=${cell.dense}, links=${cell.links}`,
        median(cell.workerMs),
        100,
      );
  }
  const mainCpuRatio = median(
    backfill.trials.map((trial) => trial.mainCpuRatio),
  );
  const wallRatio = median(backfill.trials.map((trial) => trial.wallRatio));
  check(
    "Fixture backfill main-thread CPU worker/legacy, median of three",
    mainCpuRatio,
    1,
  );
  check(
    "Fixture backfill wall time worker/legacy, median of three",
    wallRatio,
    1.3,
  );
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(
      {
        host: {
          cpu: cpus()[0]?.model,
          platform: platform(),
          arch: arch(),
          node: process.version,
          loadAtStart,
          loadAtEnd: loadavg(),
        },
        runs: RUNS,
        cells,
        backfill: { ...backfill, mainCpuRatio, wallRatio },
        checks,
      },
      null,
      2,
    ),
  );
  console.table(
    cells.map((cell) => ({
      size: cell.size,
      dense: cell.dense,
      links: cell.links,
      parseMs: median(cell.parseMs),
      workerMs: cell.workerMs.length > 0 ? median(cell.workerMs) : null,
      hostPostApplyMs:
        cell.hostPostApplyMs.length > 0 ? median(cell.hostPostApplyMs) : null,
    })),
  );
  console.table(
    backfill.trials.flatMap((trial, index) =>
      (["legacy", "worker"] as const).map((mode) => ({
        trial: index + 1,
        mode,
        mainCpuMs: medianOf(trial[mode], "mainCpuMs"),
        mainActiveMs: medianOf(trial[mode], "mainActiveMs"),
        wallMs: medianOf(trial[mode], "wallMs"),
        workerActiveMs: medianOf(trial[mode], "workerActiveMs"),
        mainCpuRatio: mode === "worker" ? trial.mainCpuRatio : null,
        wallRatio: mode === "worker" ? trial.wallRatio : null,
      })),
    ),
  );
  console.table(checks);
  expect(checks.filter((check) => !check.passed)).toEqual([]);
}, 180_000);
