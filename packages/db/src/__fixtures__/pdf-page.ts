import type { PdfTextPage } from "#pdf-text/record.ts";

/** A page that prints these lines from the top down. */
export const printedPage = (
  lines: readonly string[],
  labels: Partial<PdfTextPage["labels"]> = {},
): PdfTextPage => ({
  text: lines.map((line) => `${line}\n`).join(""),
  lines: lines
    .filter((line) => line !== "")
    .map((_, at) => ({ y: 700.4 - at * 12, fontSize: 9.5 })),
  labels: { catalog: null, detected: null, ...labels },
});
