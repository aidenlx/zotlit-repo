import type { FixturePdf } from "#test/fixtures.ts";

import { createPdfEngine } from "#/core/index.ts";
import { inlineBytes, testFetchData } from "#test/data.ts";
import { fixturePdf } from "#test/fixtures.ts";

declare const ZPR_FIRST_PAGE: {
  readonly files: readonly { readonly name: string; readonly base64: string }[];
};

export interface FirstPage {
  readonly name: string;
  readonly roundTrips: number;
  readonly reads: number;
  readonly bytes: number;
  readonly waves: readonly (readonly string[])[];
}

const papers = import.meta.glob<string>(
  "../../../../scripts/lib/fixture/assets/rougier-2014/rougier-2014.pdf",
  { eager: true, query: "?inline", import: "default" },
);

const FIXTURES: readonly FixturePdf[] = [
  "sandve-2013/sandve-2013.pdf",
  "sakimas-song/sakimas-song.pdf",
];

/** A hidden Electron window throttles its timers, so the wait for quiet keeps time in a worker. */
const after = (() => {
  const worker = new Worker(
    URL.createObjectURL(
      new Blob(
        [
          "onmessage = ({ data }) => setTimeout(() => postMessage(data.id), data.ms);",
        ],
        { type: "text/javascript" },
      ),
    ),
  );
  const waiting = new Map<number, () => void>();
  let next = 0;
  worker.addEventListener("message", ({ data }: MessageEvent<number>) => {
    const wake = waiting.get(data);
    waiting.delete(data);
    wake?.();
  });
  return (ms: number, wake: () => void) => {
    const id = next++;
    waiting.set(id, wake);
    worker.postMessage({ id, ms });
    return () => waiting.delete(id);
  };
})();

const QUIET_MS = 150;
const kib = (bytes: number) => `${Math.round(bytes / 1024)}K`;

/**
 * Opens a ranged PDF up to page 1 drawn, as the source view does, and answers
 * the reads in waves: each wave answers every read asked while pdf.js waits,
 * as one round trip of a link with a long delay does.
 */
async function firstPage(name: string, bytes: Uint8Array): Promise<FirstPage> {
  const waves: string[][] = [];
  let waiting: { offset: number; length: number; answer: () => void }[] = [];
  let cancel = () => {};
  let reads = 0;
  let total = 0;
  const answerWave = () => {
    const wave = waiting;
    waiting = [];
    if (wave.length === 0) return;
    waves.push(
      wave.map(({ offset, length }) => `${kib(offset)}+${kib(length)}`),
    );
    for (const read of wave) read.answer();
  };
  using engine = createPdfEngine({ idPrefix: "f", fetchData: testFetchData });
  await using document = await engine.load({
    kind: "ranged",
    key: name,
    name,
    size: bytes.length,
    read: (offset, length) => {
      reads++;
      total += length;
      const { promise, resolve } = Promise.withResolvers<void>();
      waiting.push({ offset, length, answer: resolve });
      cancel();
      cancel = after(QUIET_MS, answerWave);
      return promise.then(() => bytes.slice(offset, offset + length));
    },
  });
  await document.proxy.getPageLabels().catch(() => null);
  await document.proxy.getOptionalContentConfig();
  const page = await document.page(0);
  if (!page) throw new Error(`page 1 of ${name} is missing`);
  const viewport = page.getViewport({ scale: 1 });
  const canvas = window.document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
  const drawn = { name, roundTrips: waves.length, reads, bytes: total, waves };
  cancel();
  answerWave();
  return drawn;
}

export async function run(): Promise<readonly FirstPage[]> {
  const results: FirstPage[] = [];
  for (const name of FIXTURES)
    results.push(await firstPage(name, fixturePdf(name)));
  for (const [path, file] of Object.entries(papers))
    results.push(await firstPage(path.split("/").at(-1)!, inlineBytes(file)));
  for (const { name, base64 } of ZPR_FIRST_PAGE.files)
    results.push(await firstPage(name, inlineBytes(`data:;base64,${base64}`)));
  return results;
}
