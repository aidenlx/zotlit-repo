import type { PdfText, PdfTextPage } from "@zotlit/db/pdf-text";
import { DROPPED_HYPHEN } from "@zotlit/db/pdf-text";
import type {
  PdfPageSource,
  PrintedLine,
  StructuredChar,
} from "@zotlit/pdf-structure";
import {
  extractPageLabels,
  printedLines,
  structureChars,
} from "@zotlit/pdf-structure";

/** `extractPageLabels` reads the first 25 pages, with the 2 pages after the last of them. */
const LABEL_PAGES = 27;

const pageText = (lines: readonly PrintedLine[]): string =>
  lines
    .map(
      ({ text, hyphenDropped, endsParagraph }) =>
        `${text}${hyphenDropped ? DROPPED_HYPHEN : ""}\n${endsParagraph ? "\n" : ""}`,
    )
    .join("");

/**
 * Reads the text of a PDF page by page. `pause` runs after each page, and for
 * each page whose label is detected, so that the caller decides when the thread
 * is free for the next one.
 */
export async function readPdfText(
  source: PdfPageSource,
  pause: () => Promise<void>,
): Promise<PdfText> {
  const labelChars: (readonly StructuredChar[])[] = [];
  const pages: Omit<PdfTextPage, "labels">[] = [];
  for (let pageIndex = 0; pageIndex < source.numPages; pageIndex++) {
    const { chars } = structureChars(
      pageIndex,
      await source.getViewBox(pageIndex),
      await source.getChars(pageIndex),
    );
    if (pageIndex < LABEL_PAGES) labelChars.push(chars);
    const lines = printedLines(chars);
    pages.push({
      text: pageText(lines),
      lines: lines.map(({ y, fontSize }) => ({ y, fontSize })),
    });
    await pause();
  }
  const catalog = await source.getCatalogPageLabels();
  const detected = await extractPageLabels(
    { ...source, getCatalogPageLabels: () => Promise.resolve(catalog) },
    async (pageIndex) => {
      await pause();
      return labelChars[pageIndex]!;
    },
  );
  return {
    source: "layer",
    pages: pages.map((page, pageIndex) => ({
      ...page,
      labels: {
        catalog: catalog?.[pageIndex] ?? null,
        detected: detected[pageIndex] ?? null,
      },
    })),
  };
}
