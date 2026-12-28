import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parentPort } from "node:worker_threads";
import { gzipSync } from "node:zlib";

import type { PageFacts } from "@zotlit/db/pdf-record";

import { readPdf } from "./reader-pdfjs.ts";

import { extractPageStructure } from "#record/index.ts";

export interface Job {
  readonly pdf: string;
  readonly out: string;
  readonly gzip: boolean;
}

export type JobResult =
  | {
      readonly pages: number;
      readonly failedPages: readonly number[];
    }
  | { readonly error: string };

async function run({ pdf, out, gzip }: Job): Promise<JobResult> {
  const data = await readFile(pdf);
  const contentHash = createHash("md5").update(data).digest("hex");
  const task = readPdf(data);
  try {
    const record = await extractPageStructure(await task.promise);
    const { version, ...facts } = record;
    const json = `${JSON.stringify({ version, contentHash, ...facts })}\n`;
    await writeFile(out, gzip ? gzipSync(json) : json);
    const numbersWhere = (accepts: (page: PageFacts) => boolean): number[] =>
      record.pages.flatMap((page, at) => (accepts(page) ? [at + 1] : []));
    return {
      pages: record.pages.length,
      failedPages: numbersWhere(({ status }) => status === "failed"),
    };
  } finally {
    await task.destroy();
  }
}

parentPort!.on("message", (job: Job) => {
  void run(job)
    .catch((error: unknown): JobResult => ({ error: String(error) }))
    .then((result) => parentPort!.postMessage(result));
});
