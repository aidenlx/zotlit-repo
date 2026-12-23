import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort } from "node:worker_threads";
import { gzipSync } from "node:zlib";

import type { PageFacts } from "@zotlit/db/pdf-record";

import { extractPageStructure } from "#record/index.ts";

export interface Job {
  readonly pdf: string;
  readonly out: string;
  readonly gzip: boolean;
  readonly graphicsTimeLimit: number | null;
}

export type JobResult =
  | {
      readonly pages: number;
      /** Page numbers from 1. */
      readonly failedPages: readonly number[];
      readonly noGraphics: readonly number[];
    }
  | { readonly error: string };

const pdfjsUrl = import.meta.resolve("@zotlit/pdfjs/lib");
const { getDocument, GlobalWorkerOptions } = await import("@zotlit/pdfjs/lib");
GlobalWorkerOptions.workerSrc = import.meta.resolve("@zotlit/pdfjs/worker");
const pdfjsFolder = (name: string): string =>
  join(fileURLToPath(new URL(".", pdfjsUrl)), name, "/");

/** The values that ZotLit Reader has. The Node.js defaults of the font options give some glyphs other boxes. */
const READER_OPTIONS = {
  useSystemFonts: true,
  disableFontFace: false,
  // With it, pdf.js reads ICC profiles, and the colors are not those of the Reader.
  useWorkerFetch: false,
  cMapUrl: pdfjsFolder("cmaps"),
  cMapPacked: true,
  standardFontDataUrl: pdfjsFolder("standard_fonts"),
  wasmUrl: pdfjsFolder("wasm"),
  verbosity: 0,
};

async function run({
  pdf,
  out,
  gzip,
  graphicsTimeLimit,
}: Job): Promise<JobResult> {
  const data = await readFile(pdf);
  // pdf.js takes the bytes away.
  const contentHash = createHash("md5").update(data).digest("hex");
  const task = getDocument({ ...READER_OPTIONS, data: new Uint8Array(data) });
  try {
    const record = await extractPageStructure(await task.promise, {
      contentHash,
      graphicsTimeLimit,
    });
    const json = `${JSON.stringify(record)}\n`;
    await writeFile(out, gzip ? gzipSync(json) : json);
    const numbersWhere = (accepts: (page: PageFacts) => boolean): number[] =>
      record.pages.flatMap((page, at) => (accepts(page) ? [at + 1] : []));
    return {
      pages: record.pages.length,
      failedPages: numbersWhere(({ status }) => status === "failed"),
      noGraphics: numbersWhere(
        (page) => page.status === "read" && page.graphics.status !== "read",
      ),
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
