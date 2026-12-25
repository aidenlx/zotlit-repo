import "@zotlit/pdfjs/worker";
import type { PdfEngine } from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { FixturePdf } from "#test/fixtures.ts";

import { getDocument } from "@zotlit/pdfjs/lib";

import { createPdfEngine } from "#/core/index.ts";
import { inlineBytes, TEST_PLATFORM } from "#test/data.ts";
import { fixturePdf } from "#test/fixtures.ts";

const packageFiles = import.meta.glob<string>(
  "../../../node_modules/@zotlit/pdfjs/dist/{cmaps/*.bcmap,standard_fonts/*.{pfb,ttf}}",
  { eager: true, query: "?inline", import: "default" },
);
const FOLDERS: Readonly<Record<string, string>> = {
  cMapUrl: "cmaps",
  standardFontDataUrl: "standard_fonts",
};

export interface PdfjsDataReport {
  readonly cjkText: string;
  readonly packageRequests: readonly string[];
  readonly pixels: { readonly inked: number; readonly differing: number };
  readonly fetches: readonly string[];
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
        `../../../node_modules/@zotlit/pdfjs/dist/${FOLDERS[kind]}/${filename}`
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

export async function run(): Promise<PdfjsDataReport> {
  const fetches: string[] = [];
  const original = window.fetch;
  window.fetch = (input, init) => {
    fetches.push(input instanceof Request ? input.url : input.toString());
    return original(input, init);
  };
  try {
    using engine = createPdfEngine({ idPrefix: "d", platform: TEST_PLATFORM });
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
      cjkText: cjkText.slice(0, 16),
      packageRequests: [...new Set(PackageFiles.requests)].toSorted(),
      pixels: { inked, differing },
      fetches,
    };
  } finally {
    window.fetch = original;
  }
}
