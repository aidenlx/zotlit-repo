import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type {
  CorpusJob,
  CorpusResult,
  Counts,
  Outcome,
} from "./anchor-corpus-worker.ts";

const callerDir = process.env.INIT_CWD ?? process.cwd();

type Group = CorpusJob["group"];

interface Manifest {
  readonly papers: readonly { readonly file: string; readonly lang: string }[];
  readonly scanned: readonly { readonly file: string }[];
}

/** What the rows of a group must give together. A row that no bar names is for information. */
interface Bar {
  readonly name: string;
  readonly rows: RegExp;
  readonly good: readonly Outcome[];
  readonly atLeast: number;
  /** Red also when one of these groups has no item. */
  readonly groups: readonly Group[];
}

/** An answer that sends the reader to a wrong text, or hides the right one. */
const NEVER: readonly Outcome[] = [
  "wrong line",
  "wrong page",
  "ambiguous, right place lost",
];
const ALL: readonly Group[] = ["ZH", "JA", "KO", "EN", "SCANNED"];
const UNSPACED: readonly Group[] = ["ZH", "JA", "KO"];

const BARS: readonly Bar[] = [
  {
    name: "A0 unchanged file",
    rows: /^A0/u,
    good: ["exact"],
    atLeast: 0.99,
    groups: ALL,
  },
  {
    name: "Paragraph of a read answer",
    rows: /^Paragraph of a read answer/u,
    good: ["exact"],
    atLeast: 0.99,
    groups: ALL,
  },
  {
    name: "Over a page end",
    rows: /^Over a page end/u,
    good: ["exact"],
    atLeast: 0.95,
    groups: ALL,
  },
  {
    name: "B1 page inserted",
    rows: /^B1 (?!four)/u,
    good: ["relocated"],
    atLeast: 0.99,
    groups: ALL,
  },
  {
    name: "B1 four letters",
    rows: /^B1 four/u,
    good: ["relocated", "ambiguous"],
    atLeast: 1,
    groups: UNSPACED,
  },
  {
    name: "A2 one letter changed",
    rows: /^A2 one letter changed$/u,
    good: ["relocated", "relocated, other ends", "exact", "exact, other ends"],
    atLeast: 0.98,
    groups: ALL,
  },
  {
    name: "B3 other Chinese script",
    rows: /^B3/u,
    good: ["relocated"],
    atLeast: 1,
    groups: ["ZH"],
  },
  {
    name: "B4 text not in the file",
    rows: /^B4/u,
    good: ["not found"],
    atLeast: 1,
    groups: ALL,
  },
  {
    name: "Wrong number",
    rows: /^Wrong number/u,
    good: ["not found"],
    atLeast: 1,
    groups: ALL,
  },
  {
    name: "Wrong voicing",
    rows: /^Wrong voicing/u,
    good: ["not found"],
    atLeast: 1,
    groups: ["JA"],
  },
  {
    name: "Page hint, no height",
    rows: /^Page hint with no height/u,
    good: ["exact", "ambiguous"],
    atLeast: 1,
    groups: ALL,
  },
  {
    name: "Page hint wrong",
    rows: /^Page hint wrong/u,
    good: ["relocated", "ambiguous"],
    atLeast: 1,
    groups: ALL,
  },
  {
    name: "Two times, newer file",
    rows: /^Text two times.*newer file/u,
    good: ["ambiguous"],
    atLeast: 1,
    groups: ALL,
  },
  {
    name: "Two times, same file",
    rows: /^Text two times.*same file/u,
    good: ["exact"],
    atLeast: 1,
    groups: ALL,
  },
  {
    name: "Page with no text",
    rows: /^Page with no text/u,
    good: ["scanned-no-text"],
    atLeast: 1,
    groups: ["SCANNED"],
  },
];

async function jobsOf(
  folder: string,
  options: Pick<CorpusJob, "seed" | "perf">,
): Promise<CorpusJob[]> {
  const { papers, scanned } = JSON.parse(
    await readFile(join(folder, "MANIFEST.json"), "utf8"),
  ) as Manifest;
  const pdfs = [
    ...papers.map(({ file, lang }) => ({ file, group: lang.slice(0, 2) })),
    ...scanned.map(({ file }) => ({ file, group: "SCANNED" })),
  ] as { file: string; group: Group }[];
  return [...Map.groupBy(pdfs, ({ group }) => group).values()].flatMap((same) =>
    same.map(({ file, group }, at) => ({
      pdf: join(folder, file),
      other: join(folder, same[(at + 1) % same.length]!.file),
      group,
      ...options,
    })),
  );
}

async function runAll(
  jobs: readonly CorpusJob[],
  workers: number,
): Promise<CorpusResult[]> {
  const waiting = jobs.values();
  const results: CorpusResult[] = [];
  const runWorker = async (): Promise<void> => {
    for (const job of waiting) {
      const worker = new Worker(
        new URL("anchor-corpus-worker.ts", import.meta.url),
        { workerData: job },
      );
      const [result] = (await once(worker, "message")) as [CorpusResult];
      await worker.terminate();
      results.push(result);
    }
  };
  await Promise.all(Array.from({ length: workers }, runWorker));
  return results;
}

function addUp(all: readonly Counts[]): Counts {
  const sum: Counts = {};
  for (const counts of all)
    for (const [outcome, count] of Object.entries(counts))
      sum[outcome as Outcome] = (sum[outcome as Outcome] ?? 0) + count;
  return sum;
}
const total = (counts: Counts): number =>
  Object.values(counts).reduce((a, b) => a + b, 0);

const countsOf = (
  results: readonly CorpusResult[],
  group: Group,
  isIn: (row: string) => boolean,
): Counts =>
  addUp(
    results
      .filter(({ job }) => job.group === group)
      .flatMap(({ rows }) =>
        Object.entries(rows).flatMap(([row, counts]) =>
          isIn(row) ? [counts] : [],
        ),
      ),
  );

function printRows(results: readonly CorpusResult[]): void {
  const names = new Set(results.flatMap(({ rows }) => Object.keys(rows)));
  for (const name of names)
    for (const group of ALL) {
      const counts = countsOf(results, group, (row) => row === name);
      if (total(counts) === 0) continue;
      const outcomes = Object.entries(counts)
        .toSorted(([, a], [, b]) => b - a)
        .map(([outcome, count]) => `${outcome} ${count}`);
      console.log(
        `${name.padEnd(43)} ${group.padEnd(7)} ${String(total(counts)).padStart(6)}  ${outcomes.join(", ")}`,
      );
    }
}

function judgeBars(
  results: readonly CorpusResult[],
  { isWhole }: { isWhole: boolean },
): string[] {
  const red: string[] = [];
  for (const { name, rows, good, atLeast, groups } of BARS)
    for (const group of ALL) {
      const counts = countsOf(results, group, (row) => rows.test(row));
      const items = total(counts);
      const isExpected = isWhole && groups.includes(group);
      if (items === 0 && !isExpected) continue;
      const reached = good.reduce((sum, key) => sum + (counts[key] ?? 0), 0);
      const wrong = NEVER.reduce((sum, key) => sum + (counts[key] ?? 0), 0);
      const isRed = items === 0 || reached < items * atLeast || wrong > 0;
      if (isRed) red.push(`${name}, ${group}`);
      console.log(
        `${isRed ? "RED" : "ok "} ${name.padEnd(24)} ${group.padEnd(7)} ${String(items).padStart(6)}  ${((100 * reached) / items).toFixed(2).padStart(6)}% of ${100 * atLeast}%, ${wrong} wrong`,
      );
    }
  return red;
}

/** The truth of the suite: a difference makes each count above it void. */
function judgeTruth(results: readonly CorpusResult[]): string[] {
  const red: string[] = [];
  for (const [name, isError] of [
    ["lines", false],
    ["linesDiffer", true],
    ["insertedPagesDiffer", true],
    ["zoteroPlaces", false],
    ["zoteroPlacesDiffer", true],
  ] as const) {
    const count = results.reduce((sum, { checks }) => sum + checks[name], 0);
    console.log(`${name.padEnd(20)} ${count}`);
    if (isError ? count > 0 : count === 0) red.push(name);
  }
  return red;
}

/** In milliseconds for each `resolve`. */
const TIME_BARS = {
  found: { median: 0.5, p95: 5 },
  "not found": { median: Infinity, p95: 5 },
} as const;

function judgeTimes(results: readonly CorpusResult[]): string[] {
  const red: string[] = [];
  for (const [name, bar] of Object.entries(TIME_BARS))
    for (const round of results[0]!.times[name]!.keys()) {
      const times = results
        .flatMap((result) => result.times[name]![round]!)
        .toSorted((a, b) => a - b);
      const at = (share: number) => times[Math.floor(times.length * share)]!;
      const [median, p95] = [at(0.5), at(0.95)];
      const isRed = median > bar.median || p95 > bar.p95;
      if (isRed) red.push(`time, ${name}, round ${round}`);
      console.log(
        `${isRed ? "RED" : "ok "} ${name.padEnd(10)} round ${round}: ${times.length} times, median ${median.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms, max ${times.at(-1)!.toFixed(1)} ms`,
      );
    }
  return red;
}

await yargs(hideBin(process.argv))
  .scriptName("pnpm --filter @zotlit/pdf-structure anchor-corpus")
  .command(
    "$0 <folder>",
    "Resolves anchors into real PDFs and compares each answer with the place that the page geometry gives.",
    (command) =>
      command
        .positional("folder", {
          type: "string",
          demandOption: true,
          describe:
            "A folder of PDFs with a MANIFEST.json: papers with a lang (ZH, JA, KO, EN), and scanned ones",
        })
        .options({
          doc: {
            type: "string",
            describe: "Only the PDFs with this text in their path",
          },
          seed: {
            type: "string",
            default: "",
            describe: "Another text takes other samples",
          },
          jobs: {
            type: "number",
            default: 6,
            describe: "The number of PDFs to read at the same time",
          },
          perf: {
            type: "boolean",
            default: false,
            describe: "Measure the time of a resolve too. Use it with --jobs 1",
          },
          failures: {
            type: "string",
            describe: "A JSON file for each answer that is not a good one",
          },
        }),
    async ({ folder, doc = "", seed, jobs: workers, perf, failures }) => {
      const all = await jobsOf(resolve(callerDir, folder), { seed, perf });
      const jobs = all.filter(({ pdf }) => pdf.includes(doc));
      const results = await runAll(jobs, workers);
      printRows(results);
      const red = [
        ...judgeBars(results, { isWhole: jobs.length === all.length }),
        ...judgeTruth(results),
        ...(perf ? judgeTimes(results) : []),
      ];
      if (failures !== undefined)
        await writeFile(
          resolve(callerDir, failures),
          JSON.stringify(
            results.flatMap(({ job, failures: own }) =>
              own.map((failure) => ({ pdf: job.pdf, ...failure })),
            ),
            null,
            2,
          ),
        );
      const pages = results.reduce((sum, result) => sum + result.pages, 0);
      const items = results.reduce(
        (sum, { rows }) => sum + total(addUp(Object.values(rows))),
        0,
      );
      console.log(
        `${results.length} of ${all.length} PDFs, ${pages} pages, ${items} anchors, ${red.length} red${red.map((name) => `\n  ${name}`).join("")}`,
      );
      if (red.length > 0 || results.length === 0) process.exitCode = 1;
    },
  )
  .strict()
  .version(false)
  .parseAsync();
