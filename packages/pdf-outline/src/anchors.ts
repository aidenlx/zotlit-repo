import { regex } from "@zotlit/config/regex";
import type { PageLink, PageStructureRecord } from "@zotlit/db/pdf-record";

import type { OutlinePage } from "./layout.ts";

/** A heading that the PDF itself names. */
export interface Anchor {
  readonly source: "tag" | "contents";
  readonly pageIndex: number;
  readonly line: number;
  readonly level: number;
  readonly title: string;
}

interface Place {
  readonly pageIndex: number;
  readonly y: number | null;
}

interface Match {
  readonly pageIndex: number;
  readonly line: number;
  readonly title: string;
}

interface ContentsRow {
  readonly pageIndex: number;
  /** The first line below the title of the contents. */
  readonly listStart: number;
  readonly title: string;
  readonly printedPage: number;
  readonly left: number;
  readonly link: PageLink | undefined;
}

const CONTENTS_TITLE =
  /^(?:(?:table of )?contents|目录|目次|목차|inhaltsverzeichnis|sommaire)(?:\s+[ivx]+)?$/iu;
const FIGURE_LIST_TITLE = /^(?:[ivxl]+\s+)?list of (?:tables|figures)/iu;
const FIGURE_TITLE =
  /^(?:fig(?:ure)?|table|plate|tab|図|表|图|그림)\.?\s*[\dS]/iu;
const LONE_NUMBERING = /^(?:chapter|part|section)\s+[\dIVX]+$/iu;
const LONE_PAGE_NUMBER = /^(?:[ivxl]+|\d+)$/iu;
const PAGE_AT_END = regex("\\s+(\\d{1,5})\\s*$", "u");
const LEADERS_AT_END = /(?:[.·…．]\s*){2,}$/u;
const SECTION_NUMBER = regex("^\\s*(\\d+(?:\\.\\d+)*)[.\\s]", "u");

/** The contents of a shorter document are not read. */
const MIN_PAGES = 51;
const CONTENTS_PAGES = 20;
const MAX_FRONT_MATTER = 40;
const INDENT = 12;

/** The letters and digits of a text, to compare two texts. */
export const letterKey = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, "");

const unnumberedKey = (text: string): string =>
  letterKey(
    text.replace(
      /^\s*(?:(?:chapter|section|part)\s+)?\d+(?:\.\d+)*[.:、\s]+/iu,
      "",
    ),
  );

/** The lines of a page that have the title, nearest to the place. */
function locate(
  pages: readonly OutlinePage[],
  { pageIndex, y }: Place,
  title: string,
): Match | undefined {
  const page = pages[pageIndex];
  if (!page || FIGURE_TITLE.test(title) || title.startsWith("_"))
    return undefined;
  const key = letterKey(title);
  const unnumbered = unnumberedKey(title);
  if (key.length < 2) return undefined;
  let best: Match | undefined;
  let nearest = Infinity;
  for (const [line, { box }] of page.lines.entries()) {
    const distance = y === null ? 0 : Math.abs(box[3] - y);
    if (distance > 100 || distance >= nearest) continue;
    let text = "";
    for (const next of page.lines.slice(line, line + 5)) {
      text += (text === "" ? "" : " ") + next.text;
      const candidate = letterKey(text);
      if (candidate.length > key.length + 16) break;
      if (
        candidate === key ||
        (unnumbered.length >= 4 && unnumberedKey(text) === unnumbered)
      ) {
        best = { pageIndex, line, title: text };
        nearest = distance;
        break;
      }
    }
  }
  return best;
}

export function tagAnchors(pages: readonly OutlinePage[]): Anchor[] {
  const anchors: Anchor[] = [];
  for (const [pageIndex, { lines, tags }] of pages.entries()) {
    const tagOfLine = new Map(
      tags
        .filter(({ role }) => /^H[1-6]?$/.test(role))
        .flatMap((tag) => tag.lines.map((line) => [line, tag] as const)),
    );
    const linesOfTag = Map.groupBy(
      lines.keys().filter((line) => tagOfLine.has(line)),
      (line) => tagOfLine.get(line)!,
    );
    for (const [{ role }, tagged] of linesOfTag) {
      const line = tagged[0]!;
      const level = Number(role[1] ?? 1);
      const title = tagged.map((index) => lines[index]!.text).join(" ");
      const last = anchors.at(-1);
      if (
        last?.pageIndex === pageIndex &&
        last.line + 1 === line &&
        last.level === level &&
        LONE_NUMBERING.test(last.title)
      )
        anchors[anchors.length - 1] = {
          ...last,
          title: `${last.title} ${title}`,
        };
      else if (!FIGURE_TITLE.test(title) && letterKey(title).length >= 2)
        anchors.push({ source: "tag", pageIndex, line, level, title });
    }
  }
  return anchors;
}

const overlaps = (a: PageLink["box"], b: PageLink["box"]): boolean =>
  a[3] > b[1] && a[1] < b[3] && a[2] >= b[0] && a[0] <= b[2];

function rowsOfPage(
  { lines, links }: OutlinePage,
  pageIndex: number,
  listStart: number,
): ContentsRow[] {
  const rows: ContentsRow[] = [];
  let pending: OutlinePage["lines"][number][] = [];
  for (const line of lines.slice(listStart)) {
    if (
      CONTENTS_TITLE.test(line.text) ||
      LONE_PAGE_NUMBER.test(line.text.trim())
    )
      continue;
    const printed = PAGE_AT_END.exec(line.text);
    if (!printed) {
      pending = [...pending, line].slice(-3);
      continue;
    }
    const otherFont = pending.findLastIndex(({ font }) => font !== line.font);
    const wrapped = pending.slice(otherFont + 1);
    pending = [];
    const last = line.text
      .replace(PAGE_AT_END, "")
      .replace(LEADERS_AT_END, "")
      .trim();
    const title = [...wrapped.map(({ text }) => text), last].join(" ").trim();
    if (letterKey(title).length < 2 || FIGURE_TITLE.test(title)) continue;
    rows.push({
      pageIndex,
      listStart,
      title,
      printedPage: Number(printed[1]),
      left: (wrapped[0] ?? line).box[0],
      link: links?.find(
        ({ target, box }) => target.page > pageIndex && overlaps(box, line.box),
      ),
    });
  }
  return rows;
}

interface ContentsPages {
  readonly rows: readonly ContentsRow[];
  /** For each page of the contents, the first line of its list. */
  readonly listStarts: Map<number, number>;
}

function readContentsPages(pages: readonly OutlinePage[]): ContentsPages {
  const rows: ContentsRow[] = [];
  const listStarts = new Map<number, number>();
  let continues = false;
  let ofFigures = false;
  for (const [pageIndex, page] of pages.slice(0, CONTENTS_PAGES).entries()) {
    const { lines } = page;
    const titleLine = lines.findIndex(
      ({ text }, index) =>
        CONTENTS_TITLE.test(text) && (index < 4 || index < lines.length - 2),
    );
    const hasTitle = titleLine >= 0;
    if (hasTitle) ofFigures = false;
    else if (lines.slice(0, 4).some(({ text }) => FIGURE_LIST_TITLE.test(text)))
      ofFigures = true;
    const numbered = lines.filter(({ text }) => PAGE_AT_END.test(text));
    const hasLeaders =
      numbered.filter(({ text }) =>
        LEADERS_AT_END.test(text.replace(PAGE_AT_END, "")),
      ).length >= 4;
    if (
      ofFigures ||
      !(hasTitle || hasLeaders || (continues && numbered.length >= 2))
    ) {
      continues = false;
      continue;
    }
    const listStart = titleLine + 1;
    const pageRows = rowsOfPage(page, pageIndex, listStart);
    continues = pageRows.length >= 2;
    if (!continues) continue;
    if (hasTitle || hasLeaders) listStarts.set(pageIndex, listStart);
    rows.push(...pageRows);
  }
  return { rows, listStarts };
}

export interface ContentsAnchors {
  readonly anchors: readonly Anchor[];
  /** For each page of the contents, the first line of its list. The lines from there are no headings. */
  readonly listStarts: ReadonlyMap<number, number>;
}

/** The headings that a printed table of contents names. One step finds one entry. */
export function* contentsAnchors(
  pages: readonly OutlinePage[],
  { pageLabels, detectedLabels }: PageStructureRecord,
): Generator<void, ContentsAnchors> {
  if (pages.length < MIN_PAGES) return { anchors: [], listStarts: new Map() };
  const { rows, listStarts } = readContentsPages(pages);
  // With no label, pages count from 1, as in the records that the frozen model was checked with.
  const labels =
    pageLabels ?? detectedLabels ?? pages.map((_, index) => `${index + 1}`);
  const pageOfLabel = new Map(labels.map((label, index) => [label, index]));
  /** Votes for the page index of the printed page 0. */
  const offsets = new Map<number, number>();
  const vote = (offset: number): void => {
    offsets.set(offset, (offsets.get(offset) ?? 0) + 1);
  };
  const matches = new Map<ContentsRow, Match>();
  for (const row of rows) {
    const { page: pageIndex, y } = row.link?.target ?? {
      page: pageOfLabel.get(String(row.printedPage)) ?? -1,
      y: null,
    };
    if (pageIndex <= row.pageIndex) continue;
    const match = locate(pages, { pageIndex, y }, row.title);
    yield;
    if (!match) continue;
    matches.set(row, match);
    vote(pageIndex - row.printedPage);
  }
  if (offsets.size === 0)
    for (const { printedPage, title, pageIndex: listPage } of rows.slice(
      0,
      15,
    )) {
      for (let offset = -1; offset < MAX_FRONT_MATTER; offset++) {
        const pageIndex = printedPage + offset;
        if (pageIndex <= listPage) continue;
        if (locate(pages, { pageIndex, y: null }, title)) vote(offset);
      }
      yield;
    }
  const [offset, votes] = [...offsets].toSorted((a, b) => b[1] - a[1])[0] ?? [
    0, 0,
  ];
  const margin = Math.min(...rows.map(({ left }) => left));
  const anchors: Anchor[] = [];
  for (const row of rows) {
    const pageIndex = row.printedPage + offset;
    let match = matches.get(row);
    if (!match && votes >= 3 && pageIndex > row.pageIndex) {
      match = locate(pages, { pageIndex, y: null }, row.title);
      yield;
    }
    if (!match) continue;
    listStarts.set(row.pageIndex, row.listStart);
    const depth = SECTION_NUMBER.exec(row.title)?.[1]?.split(".").length;
    anchors.push({
      ...match,
      source: "contents",
      level: depth ?? (row.left - margin >= INDENT ? 2 : 1),
    });
  }
  return { anchors, listStarts };
}
