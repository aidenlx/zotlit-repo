/**
 * The version of the text that a PDF Text record holds. A PDF whose record has
 * another version is read again.
 */
export const PDF_TEXT_VERSION = 1;

/** Ends a line whose last hyphen the Reader drops: the line and the next one share a word. */
export const DROPPED_HYPHEN = "\u{ad}";

export interface PdfTextLine {
  /** The top of the line, in points from the bottom of the page. */
  readonly y: number;
  readonly fontSize: number;
}

export interface PdfTextPage {
  /** The printed lines, each with a line end. A blank line ends a paragraph. */
  readonly text: string;
  /** One entry for each printed line, in the order of the text. */
  readonly lines: readonly PdfTextLine[];
  readonly labels: {
    /** The page label that the PDF file gives. */
    readonly catalog: string | null;
    /** The page label that Zotero's reader detects on the page. */
    readonly detected: string | null;
  };
}

/** The text of one PDF file, with no position of a word. */
export interface PdfText {
  /** Where the text comes from: the text layer of the file. */
  readonly source: "layer";
  readonly pages: readonly PdfTextPage[];
}

/** A part of a record is JSON with one list for each property, because a list of alike values compresses best. */
interface StoredPart {
  readonly source: PdfText["source"];
  readonly text: readonly string[];
  readonly y: readonly (readonly number[])[];
  readonly fontSize: readonly (readonly number[])[];
  readonly catalog: readonly (string | null)[];
  readonly detected: readonly (string | null)[];
}

/** The steps of a stored number in one point. */
const Y_STEPS = 10;
const FONT_SIZE_STEPS = 2;

function toDeltas(values: readonly number[], steps: number): number[] {
  const scaled = values.map((value) => Math.round(value * steps));
  return scaled.map((value, at) => value - (scaled[at - 1] ?? 0));
}

function fromDeltas(deltas: readonly number[], steps: number): number[] {
  let value = 0;
  return deltas.map((delta) => (value += delta) / steps);
}

/** The pages of one part of a record. A search reads the parts that have its hits, not the whole record. */
const PART_PAGES = 32;

export const partOfPage = (pageIndex: number) => ({
  part: Math.floor(pageIndex / PART_PAGES),
  at: pageIndex % PART_PAGES,
});

/** The parts of the record of a PDF, in order. */
export const encodePdfText = ({ source, pages }: PdfText): string[] =>
  Array.from({ length: Math.ceil(pages.length / PART_PAGES) }, (_, part) =>
    encodePart(source, pages.slice(part * PART_PAGES, (part + 1) * PART_PAGES)),
  );

function encodePart(
  source: PdfText["source"],
  pages: readonly PdfTextPage[],
): string {
  return JSON.stringify({
    source,
    text: pages.map(({ text }) => text),
    y: pages.map(({ lines }) =>
      toDeltas(
        lines.map(({ y }) => y),
        Y_STEPS,
      ),
    ),
    fontSize: pages.map(({ lines }) =>
      toDeltas(
        lines.map(({ fontSize }) => fontSize),
        FONT_SIZE_STEPS,
      ),
    ),
    catalog: pages.map(({ labels }) => labels.catalog),
    detected: pages.map(({ labels }) => labels.detected),
  } satisfies StoredPart);
}

/** The pages of the parts of a record. */
export const decodePages = (parts: readonly string[]): PdfTextPage[] =>
  parts.flatMap((part) => {
    const stored = JSON.parse(part) as StoredPart;
    return stored.text.map((text, page) => {
      const fontSizes = fromDeltas(stored.fontSize[page]!, FONT_SIZE_STEPS);
      return {
        text,
        lines: fromDeltas(stored.y[page]!, Y_STEPS).map((y, line) => ({
          y,
          fontSize: fontSizes[line]!,
        })),
        labels: {
          catalog: stored.catalog[page]!,
          detected: stored.detected[page]!,
        },
      };
    });
  });
