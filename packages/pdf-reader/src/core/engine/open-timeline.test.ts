import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { Run } from "./open-timeline.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

const bench = process.env.ZPR_OPEN_BENCH;
const runs = Number(process.env.ZPR_OPEN_BENCH_RUNS ?? 5);
const engine = process.env.ZPR_OPEN_BENCH_ENGINE;

const median = (values: readonly number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};
const kib = (bytes: number) => `${Math.round(bytes / 1024)}K`;

function table(report: readonly Run[]): string {
  const lines: string[] = [];
  const groups = Map.groupBy(report, (run) => `${run.layout} ${run.link}`);
  lines.push(
    "layout link | ready ms med [min-max] | drawn ms med [min-max] | reads before drawn | bytes before drawn | first tail read | reads after drawn | largest read",
  );
  for (const [name, group] of groups) {
    const ready = group.map((run) => run.readyMs);
    const drawn = group.map((run) => run.drawnMs);
    const first = group[0]!;
    lines.push(
      `${name} | ${Math.round(median(ready))} [${Math.round(Math.min(...ready))}-${Math.round(Math.max(...ready))}] | ${Math.round(median(drawn))} [${Math.round(Math.min(...drawn))}-${Math.round(Math.max(...drawn))}] | ${median(group.map((run) => run.readsBeforeDrawn))} | ${kib(median(group.map((run) => run.bytesBeforeDrawn)))} | #${first.firstTailRead} | ${Math.max(...group.map((run) => run.readsAfterDrawn))} | ${kib(Math.max(...group.map((run) => run.largestRead)))}`,
    );
  }
  for (const layout of ["front", "spread"]) {
    const sample = report.find(
      (run) => run.layout === layout && run.link.startsWith("1Mbit"),
    );
    if (!sample) continue;
    lines.push(
      `\n${layout} 1Mbit+300ms, first run (size ${sample.size}): ready ${Math.round(sample.readyMs)} ms, drawn ${Math.round(sample.drawnMs)} ms`,
    );
    lines.push("# | offset | length | start ms | end ms | in flight at start");
    sample.reads.forEach((read, index) => {
      lines.push(
        `${index} | ${read.offset} | ${read.length} | ${Math.round(read.start)} | ${Math.round(read.end)} | ${read.inFlight}`,
      );
    });
  }
  return lines.join("\n");
}

it.skipIf(!testElectron || !bench)(
  "times a ranged open over a throttled link from load to page 1 drawn (bench: ZPR_OPEN_BENCH=<label> writes packages/pdf-reader/.scratch/open-timeline-<label>.txt)",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "open-timeline.browser-test.ts"),
      name: "pdfReaderOpenTimeline",
      marker: "PDF_READER_OPEN_TIMELINE",
      plugins: [binaryAssets],
      alias: {
        ...readerAlias,
        ...(engine ? { "#/core/engine/engine.ts": resolve(engine) } : {}),
      },
      define: { ZPR_BENCH: JSON.stringify({ runs, idleMs: 1500 }) },
      timeoutMs: 1_800_000,
    })) as { clockMs: number; runs: Run[] };
    const folder = resolve(import.meta.dirname, "../../../.scratch");
    await mkdir(folder, { recursive: true });
    await writeFile(
      resolve(folder, `open-timeline-${bench}.json`),
      JSON.stringify(report.runs),
    );
    await writeFile(
      resolve(folder, `open-timeline-${bench}.txt`),
      `[${bench}] a 200 ms pause took ${Math.round(report.clockMs)} ms\n${table(report.runs)}\n`,
    );
    expect(report.runs.every((run) => run.drawnDark > 1000)).toBe(true);
  },
  1_900_000,
);
