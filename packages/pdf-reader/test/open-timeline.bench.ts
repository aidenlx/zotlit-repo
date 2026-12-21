import type { RangedDocumentSource } from "#/core/index.ts";
import type { Layout } from "#test/layout-pdf.ts";

import { createPdfEngine } from "#/core/index.ts";
import { testFetchData } from "#test/data.ts";
import { layoutPdf } from "#test/layout-pdf.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";

declare const ZPR_BENCH: {
  readonly runs: number;
  readonly idleMs: number;
};

const LATER_PAGES = 10;

export interface LinkSpec {
  readonly name: string;
  readonly bitsPerSecond: number;
  readonly latencyMs: number;
}

export interface Read {
  readonly offset: number;
  readonly length: number;
  readonly start: number;
  readonly end: number;
  readonly inFlight: number;
}

export interface Run {
  readonly layout: Layout;
  readonly link: string;
  readonly size: number;
  readonly readyMs: number;
  readonly drawnMs: number;
  readonly drawnDark: number;
  readonly reads: readonly Read[];
  readonly readsBeforeDrawn: number;
  readonly bytesBeforeDrawn: number;
  readonly firstTailRead: number;
  readonly readsAfterDrawn: number;
  readonly largestRead: number;
  readonly requestsBeforeDrawn: number;
  readonly laterMs: number;
  readonly laterRequests: number;
}

export const LINKS: readonly LinkSpec[] = [
  { name: "1Mbit+300ms", bitsPerSecond: 1e6, latencyMs: 300 },
  { name: "10Mbit+500ms", bitsPerSecond: 10e6, latencyMs: 500 },
];

const clock = (() => {
  const worker = new Worker(
    URL.createObjectURL(
      new Blob(
        [
          "onmessage = ({ data }) => setTimeout(() => postMessage(data.id), data.ms);",
        ],
        {
          type: "text/javascript",
        },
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
  return {
    after(ms: number, wake: () => void): () => void {
      const id = next++;
      waiting.set(id, wake);
      worker.postMessage({ id, ms });
      return () => waiting.delete(id);
    },
  };
})();

function throttled(
  bytes: Uint8Array,
  link: LinkSpec,
  t0: number,
): RangedDocumentSource & {
  readonly reads: Read[];
  readonly issued: () => number;
} {
  const reads: Read[] = [];
  let issued = 0;
  const active = new Set<{ remaining: number; done: () => void }>();
  let open = 0;
  let last = performance.now();
  let cancel = () => {};
  const perMs = link.bitsPerSecond / 8 / 1000;
  const advance = () => {
    const now = performance.now();
    if (active.size > 0) {
      const share = ((now - last) * perMs) / active.size;
      for (const transfer of active) {
        transfer.remaining -= share;
        if (transfer.remaining <= 0.5) {
          active.delete(transfer);
          transfer.done();
        }
      }
    }
    last = now;
    cancel();
    if (active.size > 0) {
      const least = Math.min(
        ...[...active].map((transfer) => transfer.remaining),
      );
      cancel = clock.after(Math.max(1, (least * active.size) / perMs), advance);
    }
  };
  return {
    kind: "ranged",
    key: "bench.pdf",
    name: "bench.pdf",
    size: bytes.length,
    reads,
    issued: () => issued,
    read: (offset, length) => {
      issued++;
      const start = performance.now() - t0;
      const inFlight = open++;
      const { promise, resolve } = Promise.withResolvers<void>();
      clock.after(link.latencyMs, () => {
        if (!Number.isFinite(perMs)) return resolve();
        advance();
        active.add({ remaining: length, done: resolve });
        advance();
      });
      return promise.then(() => {
        open--;
        reads.push({
          offset,
          length,
          start,
          end: performance.now() - t0,
          inFlight,
        });
        return bytes.slice(offset, offset + length);
      });
    },
  };
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => clock.after(milliseconds, resolve));
}

async function once(
  engine: ReturnType<typeof createPdfEngine>,
  { layout, bytes }: { readonly layout: Layout; readonly bytes: Uint8Array },
  link: LinkSpec,
): Promise<Run> {
  const t0 = performance.now();
  const source = throttled(bytes, link, t0);
  await using document = await engine.load(source);
  const readyMs = performance.now() - t0;
  const page = await document.page(0);
  if (!page) throw new Error("page 1 is missing");
  const viewport = page.getViewport({ scale: 1 });
  const canvas = window.document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
  const drawnMs = performance.now() - t0;
  const requestsBeforeDrawn = source.issued();
  for (let index = 1; index <= LATER_PAGES; index++) {
    const later = await document.page(index);
    if (!later) throw new Error(`page ${index + 1} is missing`);
    const shown = later.getViewport({ scale: 1 });
    const surface = window.document.createElement("canvas");
    surface.width = Math.round(shown.width);
    surface.height = Math.round(shown.height);
    await later.render({ canvas: surface, viewport: shown }).promise;
  }
  const laterMs = performance.now() - t0 - drawnMs;
  const laterRequests = source.issued() - requestsBeforeDrawn;
  const before = source.reads.filter((read) => read.end <= drawnMs);
  const { data } = canvas
    .getContext("2d")!
    .getImageData(0, 0, canvas.width, canvas.height);
  let drawnDark = 0;
  for (let offset = 0; offset < data.length; offset += 4)
    if (data[offset]! < 64) drawnDark++;
  await pause(ZPR_BENCH.idleMs);
  const ordered = source.reads.toSorted((a, b) => a.start - b.start);
  return {
    layout,
    link: link.name,
    size: bytes.length,
    readyMs,
    drawnMs,
    drawnDark,
    reads: ordered,
    readsBeforeDrawn: before.length,
    bytesBeforeDrawn: before.reduce((sum, read) => sum + read.length, 0),
    firstTailRead: ordered.findIndex(
      (read) => read.offset + read.length >= bytes.length,
    ),
    readsAfterDrawn: source.reads.length - before.length,
    largestRead: Math.max(...source.reads.map((read) => read.length)),
    requestsBeforeDrawn,
    laterMs,
    laterRequests,
  };
}

export async function run(): Promise<{
  readonly clockMs: number;
  readonly runs: readonly Run[];
}> {
  const tick = performance.now();
  await pause(200);
  const clockMs = performance.now() - tick;
  using engine = createPdfEngine({ idPrefix: "b", fetchData: testFetchData });
  await (
    await engine.load(bytesSource("warm.pdf", pagesPdf(1)))
  )[Symbol.asyncDispose]();
  const runs: Run[] = [];
  for (const layout of ["front", "spread"] as const) {
    const bytes = layoutPdf(layout);
    for (let round = 0; round < ZPR_BENCH.runs; round++) {
      for (const link of LINKS)
        runs.push(await once(engine, { layout, bytes }, link));
    }
  }
  return { clockMs, runs };
}
