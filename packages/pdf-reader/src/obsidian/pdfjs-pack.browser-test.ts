import "@zotlit/pdfjs/worker";
import type { PdfEngine, PdfjsData, PdfjsDataSource } from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { FixturePdf } from "#test/fixtures.ts";

import { getDocument } from "@zotlit/pdfjs/lib";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import { createPdfEngine, PdfjsDataError } from "#/core/index.ts";
import group from "#/generated/pack/pdfjs-data.bin?inline";
import worker from "#/generated/pack/pdfjs-worker.js?raw";
import { readPdfjsPack } from "#/obsidian/pdfjs-pack.ts";
import { PDFJS_PACK_ENTRIES } from "#/pack-entries.ts";
import { inlineBytes, TEST_PLATFORM } from "#test/data.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { fixtureSource, mountFixture, nextEvent } from "#test/reader.ts";

const packageFiles = import.meta.glob<string>(
  "../../node_modules/@zotlit/pdfjs/dist/{cmaps/*.bcmap,standard_fonts/*.{pfb,ttf}}",
  { eager: true, query: "?inline", import: "default" },
);
const FOLDERS: Readonly<Record<string, string>> = {
  cMapUrl: "cmaps",
  standardFontDataUrl: "standard_fonts",
};

export interface PdfjsPackReport {
  readonly packReads: number;
  readonly cjkText: string;
  readonly packageRequests: readonly string[];
  readonly pixels: { readonly inked: number; readonly differing: number };
  readonly fetches: readonly string[];
  readonly outdated: string;
  readonly prompt: {
    readonly reason: string | undefined;
    readonly page: string | undefined;
    readonly reloaded: boolean;
  };
}

class PackageFiles {
  static readonly requests: string[] = [];

  fetch({
    kind,
    filename,
  }: {
    readonly kind: string;
    readonly filename: string;
  }): Promise<Uint8Array> {
    PackageFiles.requests.push(filename);
    const file =
      packageFiles[
        `../../node_modules/@zotlit/pdfjs/dist/${FOLDERS[kind]}/${filename}`
      ];
    if (file === undefined) throw new Error(`No PDF.js ${kind} ${filename}`);
    return Promise.resolve(inlineBytes(file));
  }
}

async function draw(page: PDFPageProxy): Promise<Uint8ClampedArray> {
  const viewport = page.getViewport({ scale: 2 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas context unavailable");
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

async function engineText(engine: PdfEngine, name: FixturePdf) {
  await using loaded = await engine.load({
    key: name,
    name,
    read: async () => fixturePdf(name),
  });
  const content = await loaded.textContent(0);
  if (!content) throw new Error(`${name} has no current text`);
  return content.items
    .map((item) => ("str" in item ? item.str : ""))
    .join("")
    .replaceAll(/\s/g, "");
}

async function enginePixels(engine: PdfEngine, name: FixturePdf) {
  await using loaded = await engine.load({
    key: name,
    name,
    read: async () => fixturePdf(name),
  });
  const page = await loaded.page(0);
  if (!page) throw new Error(`${name} has no current page`);
  return await draw(page);
}

async function packagePixels(name: FixturePdf) {
  const task = getDocument({
    data: fixturePdf(name),
    docBaseId: "package",
    useWorkerFetch: false,
    cMapPacked: true,
    BinaryDataFactory: PackageFiles,
  });
  try {
    return await draw(await (await task.promise).getPage(1));
  } finally {
    await task.destroy();
  }
}

async function packOf(version: string): Promise<{
  readonly url: string;
  readonly pins: Record<string, { version: string; sha256: string }>;
}> {
  const entries = [
    [PDFJS_PACK_ENTRIES.worker, new TextEncoder().encode(worker)],
    [PDFJS_PACK_ENTRIES.data, inlineBytes(group) as Uint8Array<ArrayBuffer>],
  ] as const;
  const sources = await Promise.all(
    entries.map(async ([name, bytes]) => ({
      name,
      bytes,
      sha256: await sha256Hex(bytes),
      upstreamVersion: version,
    })),
  );
  const pack = await writePack({ entries: sources });
  return {
    url: URL.createObjectURL(new Blob([pack], { type: "text/javascript" })),
    pins: Object.fromEntries(
      sources.map(({ name, sha256 }) => [name, { version: "1.0.0", sha256 }]),
    ),
  };
}

async function noPackPrompt(
  data: PdfjsData,
): Promise<PdfjsPackReport["prompt"]> {
  let installed = false;
  let notify = () => {};
  const source: PdfjsDataSource = {
    read: async () => {
      if (installed) return data;
      throw PdfjsDataError.make({
        refusal: "pack-absent",
        page: "obsidian://show-plugin?id=zotlit-resources",
      });
    },
    watch: (onChange) => {
      notify = onChange;
      return () => {};
    },
  };
  using engine = createPdfEngine({
    idPrefix: "p",
    platform: TEST_PLATFORM,
    data: source,
  });
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/mock-form.pdf"),
  });
  await mounted.reader.whenReady();
  const { failure } = mounted.reader.state.get();
  const ready = nextEvent(mounted.reader, "ready");
  installed = true;
  notify();
  await ready;
  return {
    reason: failure?.reason,
    page: failure?.page,
    reloaded: mounted.reader.state.get().status === "ready",
  };
}

export async function run(): Promise<PdfjsPackReport> {
  const { url, pins } = await packOf("1.0.0");
  let packReads = 0;
  const pack: PdfjsDataSource = {
    read: async () => {
      packReads++;
      const read = await readPdfjsPack(url, pins);
      if (!read.ok) throw new Error(read.failure.kind);
      return read.data;
    },
  };
  const older = await packOf("0.9.0");
  const outdated = await readPdfjsPack(older.url, {
    ...pins,
    [PDFJS_PACK_ENTRIES.data]: {
      version: "1.0.0",
      sha256: "0".repeat(64),
    },
  });
  const fetches: string[] = [];
  const original = window.fetch;
  window.fetch = (input, init) => {
    fetches.push(input instanceof Request ? input.url : input.toString());
    return original(input, init);
  };
  try {
    using engine = createPdfEngine({
      idPrefix: "d",
      platform: TEST_PLATFORM,
      data: pack,
    });
    const cjkText = await engineText(engine, "pdf-reader/mock-form.pdf");
    const ours = await enginePixels(engine, "pdf-reader/standard-fonts.pdf");
    const theirs = await packagePixels("pdf-reader/standard-fonts.pdf");
    let inked = 0;
    let differing = 0;
    for (let offset = 0; offset < ours.length; offset++) {
      if (offset % 4 === 0 && ours[offset]! < 128) inked++;
      if (ours[offset] !== theirs[offset]) differing++;
    }
    return {
      packReads,
      cjkText: cjkText.slice(0, 16),
      packageRequests: [...new Set(PackageFiles.requests)].toSorted(),
      pixels: { inked, differing },
      fetches,
      outdated: outdated.ok ? "read" : outdated.failure.kind,
      prompt: await noPackPrompt(await pack.read()),
    };
  } finally {
    window.fetch = original;
    URL.revokeObjectURL(url);
    URL.revokeObjectURL(older.url);
  }
}
