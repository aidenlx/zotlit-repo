import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Node.js 26 has no Math.sumPrecise. Without it, pdf.js silently drops embedded fonts and can misplace text.
Object.assign(Math, {
  sumPrecise: (values: readonly number[]) =>
    values.reduce((sum, value) => sum + value, 0),
});

const pdfjsUrl = import.meta.resolve("@zotlit/pdfjs/lib");
const { getDocument, GlobalWorkerOptions } = await import("@zotlit/pdfjs/lib");
GlobalWorkerOptions.workerSrc = import.meta.resolve("@zotlit/pdfjs/worker");
const pdfjsFolder = (name: string): string =>
  join(fileURLToPath(new URL(".", pdfjsUrl)), name, "/");

/** The values that ZotLit Reader has. The Node.js defaults of the font options give some glyphs other boxes. */
const READER_OPTIONS = {
  useSystemFonts: true,
  disableFontFace: false,
  useWorkerFetch: false,
  cMapUrl: pdfjsFolder("cmaps"),
  cMapPacked: true,
  standardFontDataUrl: pdfjsFolder("standard_fonts"),
  wasmUrl: pdfjsFolder("wasm"),
  verbosity: 0,
};

export const readPdf = (data: Uint8Array) =>
  getDocument({ ...READER_OPTIONS, data: new Uint8Array(data) });
