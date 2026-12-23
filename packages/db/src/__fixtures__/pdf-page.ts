import type {
  DocumentFacts,
  PageStructureRecord,
  ReadPage,
} from "#pdf-record/types.ts";

/** A soft hyphen at the end of a line stands for a hyphen that the Reader dropped. */
export const printedPage = (lines: readonly string[]): ReadPage => ({
  status: "read",
  view: [0, 0, 612, 792],
  rotate: 0,
  userUnit: 1,
  quality: { chars: lines.join("").length, invisible: 0, noUnicode: 0 },
  lines: lines.map((line, at) => {
    const hyphenDropped = line.endsWith("\u{ad}");
    const top = 700.4 - at * 12;
    return {
      text: hyphenDropped ? line.slice(0, -1) : line,
      hyphenDropped,
      endsParagraph: false,
      box: [72, top - 9.5, 540, top],
      font: 0,
      fontSize: 9.5,
      rotation: 0,
      baseline: top - 7,
      fill: 0,
      mcid: null,
    };
  }),
  tags: [],
  graphics: { status: "read", boxes: [] },
  links: null,
  dois: [],
});

export const printedRecord = (
  pages: readonly (readonly string[])[],
  facts: Partial<DocumentFacts> = {},
): PageStructureRecord => ({
  schemaVersion: 1,
  extractorVersion: 1,
  contentHash: "hash",
  tagged: false,
  pageLabels: null,
  detectedLabels: [],
  fonts: [{ name: "Serif", family: "Serif", bold: false, italic: false }],
  outline: [],
  ...facts,
  pages: pages.map(printedPage),
});
