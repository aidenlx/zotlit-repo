import { readFile } from "node:fs/promises";

import type {
  LineFacts,
  PageLink,
  PageStructureRecord,
  ReadPage,
  TagFacts,
} from "@zotlit/db/pdf-record";
import { RECORD_VERSION } from "@zotlit/db/pdf-record";
import { extractPageStructure } from "@zotlit/pdf-structure/record";
import { getDocument, GlobalWorkerOptions } from "@zotlit/pdfjs/lib";

GlobalWorkerOptions.workerSrc = import.meta.resolve("@zotlit/pdfjs/worker");

const ASSETS = new URL("../../../scripts/lib/fixture/assets/", import.meta.url);

/** A paper of ten rules, each with a title, and with no bookmarks. */
export async function paperRecord(): Promise<PageStructureRecord> {
  const pdf = await readFile(new URL("sandve-2013/sandve-2013.pdf", ASSETS));
  const task = getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
  try {
    return await extractPageStructure(await task.promise, {
      contentHash: "hash",
    });
  } finally {
    await task.destroy();
  }
}

const TEXT = { font: 0, fontSize: 10 };
const BOLD = { font: 1, fontSize: 14 };
const WORDS =
  "the measured values of each sample agree with those of the first series and".split(
    " ",
  );

const line = (
  text: string,
  top: number,
  { font, fontSize, left = 72 }: typeof TEXT & { readonly left?: number } = TEXT,
): LineFacts => ({
  text,
  hyphenDropped: false,
  endsParagraph: font === BOLD.font,
  box: [left, top - fontSize, left + text.length * fontSize * 0.5, top],
  font,
  fontSize,
  rotation: 0,
  baseline: top - fontSize * 0.8,
});

const sentence = (seed: number): string =>
  WORDS.map((_, index) => WORDS[(index * 5 + seed) % WORDS.length]).join(" ");

const page = (
  lines: readonly LineFacts[],
  facts: Partial<ReadPage> = {},
): ReadPage => ({
  status: "read",
  view: [0, 0, 612, 792],
  rotate: 0,
  userUnit: 1,
  quality: { chars: 1000, invisible: 0, noUnicode: 0 },
  lines,
  tags: [],
  links: [],
  dois: [],
  ...facts,
});

const record = (pages: readonly ReadPage[]): PageStructureRecord => ({
  version: RECORD_VERSION,
  contentHash: "0".repeat(32),
  tagged: false,
  pageLabels: null,
  detectedLabels: pages.map(() => ""),
  fonts: [
    { name: "Times-Roman", family: "Times", bold: false, italic: false },
    { name: "Times-Bold", family: "Times", bold: true, italic: false },
  ],
  outline: [],
  pages,
});

const textPage = (seed: number, first: readonly LineFacts[] = []): ReadPage =>
  page([
    ...first,
    ...Array.from({ length: 40 }, (_, index) =>
      line(sentence(seed + index), 700 - index * 14),
    ),
  ]);

/** The printed page numbers of the contents fit no page, so that only the links tell the places. */
export function linkedContentsRecord(): PageStructureRecord {
  const sections = [
    { title: "1 First steps", pageIndex: 3, level: 1 },
    { title: "1.1 Tools of the trade", pageIndex: 10, level: 2 },
    { title: "2 Further work", pageIndex: 30, level: 1 },
  ];
  const rows = sections.map(({ title }, index) =>
    line(`${title} ........ ${901 + index * 20}`, 660 - index * 20),
  );
  const links = sections.map(
    ({ pageIndex }, index): PageLink => ({
      box: rows[index]!.box,
      target: { page: pageIndex, x: 72, y: 740 },
    }),
  );
  return record(
    Array.from({ length: 52 }, (_, pageIndex) => {
      if (pageIndex === 1)
        return page([line("Contents", 700, BOLD), ...rows], { links });
      const section = sections.find((each) => each.pageIndex === pageIndex);
      return textPage(
        pageIndex,
        section ? [line(section.title, 740)] : [],
      );
    }),
  );
}

/** One heading with a structure tag, in the font of the text. */
export function taggedRecord(): PageStructureRecord {
  const tags: TagFacts[] = [{ role: "H2", parent: null, lines: [0] }];
  return record([
    { ...textPage(0, [line("A heading that only the tag tells", 740)]), tags },
    textPage(1),
  ]);
}

/** One page of many short columns, with a bold heading before each block of 50 lines. */
export function denseRecord(lineCount: number): PageStructureRecord {
  const lines = Array.from({ length: lineCount }, (_, index) => {
    const column = Math.floor(index / 50);
    const row = index % 50;
    const top = 760 - row * 14;
    const left = 20 + column * 200;
    return row === 0
      ? line(`${column + 1}. Block of data`, top, { ...BOLD, left })
      : line(sentence(index).slice(0, 36), top, { ...TEXT, left });
  });
  return record([page(lines, { view: [0, 0, 5000, 792] }), textPage(0)]);
}
