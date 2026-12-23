import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { Job, JobResult } from "./extract-record-worker.ts";

const callerDir = process.env.INIT_CWD ?? process.cwd();

const linesOf = async (path: string): Promise<string[]> =>
  (await readFile(path, "utf8"))
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

const recordName = (pdf: string, gzip: boolean): string =>
  `${basename(pdf).replace(/\.pdf$/i, "")}.json${gzip ? ".gz" : ""}`;

function checkNames(jobs: readonly Job[]): void {
  // Paper.json and paper.json are one file on a Mac.
  for (const [out, same] of Map.groupBy(jobs, (job) => job.out.toLowerCase()))
    if (same.length > 1)
      throw new Error(
        `These PDFs have the same record file ${out}: ${same.map(({ pdf }) => pdf).join(", ")}. Give each its own name, or use one --out for each folder.`,
      );
}

const pagesText = (what: string, pages: readonly number[]): string =>
  pages.length === 0 ? "" : `, ${what}: ${pages.join(" ")}`;

async function extractAll(
  jobs: readonly Job[],
  workers: number,
): Promise<number> {
  let failed = 0;
  const waiting = jobs.values();
  const runWorker = async (): Promise<void> => {
    let worker: Worker | null = null;
    for (const job of waiting) {
      worker ??= new Worker(
        new URL("extract-record-worker.ts", import.meta.url),
      );
      const answer = once(worker, "message") as Promise<[JobResult]>;
      worker.postMessage(job);
      // A worker that ends, such as with no memory left, gives an error here.
      const [result] = await answer.catch((error: unknown): [JobResult] => {
        worker = null;
        return [{ error: String(error) }];
      });
      if ("error" in result) {
        failed++;
        console.error(`FAILED ${job.pdf}: ${result.error}`);
      } else {
        console.log(
          `${job.out}: ${result.pages} pages${pagesText("not read", result.failedPages)}${pagesText("no graphics", result.noGraphics)}`,
        );
      }
    }
    await worker?.terminate();
  };
  await Promise.all(Array.from({ length: workers }, runWorker));
  return failed;
}

await yargs(hideBin(process.argv))
  .scriptName("pnpm --filter @zotlit/pdf-structure extract-record")
  .command(
    "$0 [pdf..]",
    "Writes the page-structure record of each PDF as a JSON file, with the extractor of the ZotLit plugin. The record of paper.pdf is paper.json.",
    (command) =>
      command
        .positional("pdf", {
          type: "string",
          array: true,
          default: [] as string[],
          describe: "Paths of PDF files",
        })
        .options({
          list: {
            type: "string",
            describe: "A text file with one PDF path on each line",
          },
          out: {
            type: "string",
            demandOption: true,
            describe: "The folder of the records",
          },
          gzip: {
            type: "boolean",
            default: false,
            describe: "Write .json.gz files",
          },
          jobs: {
            type: "number",
            default: 1,
            describe: "The number of PDFs to read at the same time",
          },
          "graphics-time-limit": {
            type: "number",
            describe:
              "The longest time to read the drawings of one page, in milliseconds. Without it there is no limit, so that each computer gives the same record",
          },
        })
        .check(({ jobs, pdf, list, "graphics-time-limit": timeLimit }) => {
          if (!Number.isInteger(jobs) || jobs < 1)
            throw new Error("--jobs must be a whole number from 1.");
          if (timeLimit !== undefined && !(timeLimit > 0))
            throw new Error(
              "--graphics-time-limit must be a number of milliseconds above 0.",
            );
          if (pdf.length === 0 && list === undefined)
            throw new Error("Give PDF paths, or --list with a file of paths.");
          return true;
        }),
    async (argv) => {
      const out = resolve(callerDir, argv.out);
      const listed =
        argv.list === undefined
          ? []
          : await linesOf(resolve(callerDir, argv.list));
      const jobs = [...argv.pdf, ...listed].map((pdf): Job => ({
        pdf: resolve(callerDir, pdf),
        out: join(out, recordName(pdf, argv.gzip)),
        gzip: argv.gzip,
        graphicsTimeLimitMs: argv["graphics-time-limit"] ?? null,
      }));
      checkNames(jobs);
      await mkdir(out, { recursive: true });
      const failed = await extractAll(jobs, Math.min(argv.jobs, jobs.length));
      console.log(`${jobs.length - failed} records written, ${failed} failed`);
      if (failed > 0) process.exitCode = 1;
    },
  )
  .example("$0 --list pdfs.txt --out records --gzip --jobs 6", "")
  .epilogue(
    [
      "A relative path starts at the folder where you run the command. A file of an earlier run is replaced.",
      "The same PDF always gives the same bytes. The fields are in the README of the package, under 'The page-structure record'.",
      "A PDF that cannot be read goes to stderr as 'FAILED <path>: <reason>' and the others go on. The exit code is then 1.",
    ].join("\n"),
  )
  .strict()
  .version(false)
  .parseAsync();
