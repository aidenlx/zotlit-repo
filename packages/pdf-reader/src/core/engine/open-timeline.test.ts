import type { Run } from "#test/open-timeline.bench.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { RoundTrips } from "./round-trips.browser-test.ts";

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
  const lines = [
    "layout link | page 1 ms med [min-max] | requests before page 1 | pages 2-11 ms med [min-max] | requests for pages 2-11 | bytes before page 1",
  ];
  const spread = (values: readonly number[]) =>
    `${Math.round(median(values))} [${Math.round(Math.min(...values))}-${Math.round(Math.max(...values))}]`;
  for (const [name, group] of Map.groupBy(
    report,
    (run) => `${run.layout} ${run.link}`,
  )) {
    lines.push(
      `${name} | ${spread(group.map((run) => run.drawnMs))} | ${median(group.map((run) => run.requestsBeforeDrawn))} | ${spread(group.map((run) => run.laterMs))} | ${median(group.map((run) => run.laterRequests))} | ${kib(median(group.map((run) => run.bytesBeforeDrawn)))}`,
    );
  }
  return lines.join("\n");
}

it.skipIf(!testElectron)(
  "reads the first and the last chunk of a ranged source together, and each of pages 2 to 11 in one request at most",
  async () => {
    const report = (await runInElectron({
      entry: resolve(import.meta.dirname, "round-trips.browser-test.ts"),
      name: "pdfReaderRoundTrips",
      marker: "PDF_READER_ROUND_TRIPS",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 60_000,
    })) as RoundTrips;
    expect(report.headAndTailTogether).toBe(true);
    expect(report.laterPages).toBeLessThanOrEqual(10);
  },
  90_000,
);

it.skipIf(!testElectron || !bench)(
  "times a ranged open over a throttled link to page 1 and pages 2 to 11 drawn (bench: ZPR_OPEN_BENCH=<label> writes packages/pdf-reader/.scratch/open-timeline-<label>.txt)",
  async () => {
    const report = (await runInElectron({
      entry: resolve(
        import.meta.dirname,
        "../../../test/open-timeline.bench.ts",
      ),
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
