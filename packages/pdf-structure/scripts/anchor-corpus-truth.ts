import type { Rect, StructuredChar } from "#chars.ts";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { PageLines } from "@zotlit/db/__fixtures__/page-text";
import {
  bodyWithLines,
  linesOfPages,
  pageView,
  withoutClipped,
} from "@zotlit/db/__fixtures__/page-text";
import type { PageStructureRecord, ReadPage } from "@zotlit/db/pdf-record";
import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import { quoteAt } from "@zotlit/shared/anchor-quote";
import { normalizeRun } from "@zotlit/shared/text-norm";

import type { readPdf } from "./reader-pdfjs.ts";

import { structureChars, zoteroChars } from "#chars.ts";
import { extractPageStructure } from "#record/index.ts";
import { readableChars } from "#text-selection.ts";

export type PdfFile = Awaited<ReturnType<typeof readPdf>["promise"]>;
export type LivePage = readonly StructuredChar[];

export async function livePages(pdf: PdfFile): Promise<LivePage[]> {
  const pages: LivePage[] = [];
  for (let at = 0; at < pdf.numPages; at++) {
    const page = await pdf.getPage(at + 1);
    const [left = 0, bottom = 0, right = 0, top = 0] = page.view;
    const content = await page.getTextContent({ includeChars: true });
    const { chars } = structureChars(
      at,
      [left, bottom, right, top],
      zoteroChars(content),
    );
    pages.push(readableChars(chars));
    page.cleanup();
  }
  return pages;
}

/** The place of an anchor text in the file, from the geometry of the record and never from the resolver. */
export interface Truth {
  readonly first: { readonly pageIndex: number; readonly offset: number };
  readonly last: { readonly pageIndex: number; readonly offset: number };
  /** The boxes of the lines that hold the text, by page. */
  readonly boxes: ReadonlyMap<number, readonly Rect[]>;
}

export interface Sample {
  readonly anchor: DurableAnchor<PdfLocator>;
  readonly truth: Truth;
}

/** The text of a page as search and AI answers have it. */
interface PageBody {
  readonly text: string;
  /** The offset of the character, or -1 for a joint between two lines. */
  readonly offsets: Int32Array;
  /** The place of the line in the record. */
  readonly places: Int32Array;
  readonly page: ReadPage | null;
  readonly furniture: readonly number[];
  readonly printed: readonly LineSource[];
  /** `start` and `end` are units of `text`. */
  readonly bodyLines: readonly {
    readonly place: number;
    readonly start: number;
    readonly end: number;
  }[];
}

interface LineSource {
  readonly text: string;
  /** The character of each unit of the text. */
  readonly offsets: readonly number[];
  readonly chars: readonly StructuredChar[];
}

/** The printed lines of the record again, with the character of each unit. */
function lineSources(chars: LivePage): LineSource[] {
  const lines: LineSource[] = [];
  let text = "";
  let offsets: number[] = [];
  let start = 0;
  for (const [at, char] of chars.entries()) {
    const printed = `${char.ignorable ? "" : char.c}${char.spaceAfter ? " " : ""}`;
    for (const unit of printed.split("")) {
      const isSpace = /\s/u.test(unit);
      if (isSpace && (text === "" || text.endsWith(" "))) continue;
      text += isSpace ? " " : unit;
      offsets.push(at);
    }
    if (!char.lineBreakAfter && at < chars.length - 1) continue;
    const isLoneHyphen = char.ignorable && char.c === "-" && !/\S$/u.test(text);
    if (isLoneHyphen) {
      text += "-";
      offsets.push(at);
    }
    const line = normalizeRun(text, "NFC");
    const length = line.text.trimEnd().length;
    const lineChars = chars.slice(start, at + 1);
    if (length > 0 && !lineChars.every(({ clipped }) => clipped))
      lines.push({
        text: line.text.slice(0, length),
        offsets: Array.from(
          line.sourceStart.subarray(0, length),
          (source) => offsets[source]!,
        ),
        chars: lineChars,
      });
    start = at + 1;
    text = "";
    offsets = [];
  }
  return lines;
}

/** The lines of the record that are not the lines of the live page. */
interface TruthChecks {
  lines: number;
  linesDiffer: number;
}

export interface CorpusPdf {
  readonly md5: string;
  readonly record: PageStructureRecord;
  readonly live: readonly LivePage[];
  readonly bodies: readonly PageBody[];
  readonly furniture: readonly (readonly Rect[])[];
  readonly lines: readonly PageLines[];
  readonly checks: TruthChecks;
}

function boxOf(chars: readonly StructuredChar[]): Rect {
  return [
    Math.min(...chars.map(({ rect }) => rect[0])),
    Math.min(...chars.map(({ rect }) => rect[1])),
    Math.max(...chars.map(({ rect }) => rect[2])),
    Math.max(...chars.map(({ rect }) => rect[3])),
  ];
}

export const md5Of = async (path: string): Promise<string> =>
  createHash("md5")
    .update(await readFile(path))
    .digest("hex");

export async function corpusPdf(pdf: PdfFile, md5: string): Promise<CorpusPdf> {
  const extracted = await extractPageStructure(pdf, { contentHash: md5 });
  const record = { ...extracted, pages: extracted.pages.map(withoutClipped) };
  const live = await livePages(pdf);
  const linesOfEachPage = linesOfPages(record.pages);
  const checks: TruthChecks = { lines: 0, linesDiffer: 0 };
  const bodies = record.pages.map((page, at): PageBody => {
    const lines = linesOfEachPage[at]!;
    const { body: text, lines: linesOfText } = bodyWithLines(page, lines);
    const offsets = new Int32Array(text.length).fill(-1);
    const places = new Int32Array(text.length).fill(-1);
    if (page.status === "failed")
      return {
        text,
        offsets,
        places,
        page: null,
        furniture: [],
        printed: [],
        bodyLines: [],
      };
    const sources = lineSources(live[at]!);
    for (const [place, facts] of page.lines.entries()) {
      const source = sources[place];
      const box = source && boxOf(source.chars);
      checks.lines++;
      if (
        source?.text !== facts.text ||
        box?.some((side, i) => Math.abs(side - facts.box[i]!) > 0.1)
      )
        checks.linesDiffer++;
    }
    const bodyPlaces = page.lines
      .keys()
      .filter((place) => !lines.furniture.includes(place))
      .toArray();
    const bodyLines = linesOfText.map(({ facts, start }, i) => {
      const place = bodyPlaces[i]!;
      for (let unit = 0; unit < facts.text.length; unit++) {
        offsets[start + unit] = sources[place]?.offsets[unit] ?? -1;
        places[start + unit] = place;
      }
      return { place, start, end: start + facts.text.length };
    });
    return {
      text,
      offsets,
      places,
      page,
      furniture: lines.furniture,
      printed: sources,
      bodyLines,
    };
  });
  return {
    md5,
    record,
    live,
    bodies,
    furniture: bodies.map(({ page, furniture }) =>
      furniture.map((place) => page!.lines[place]!.box),
    ),
    lines: linesOfEachPage,
    checks,
  };
}

export const boxesOf = (
  { page, furniture }: PageBody,
  first: number,
  last: number,
): Rect[] =>
  page === null
    ? []
    : page.lines.flatMap(({ box }, place) =>
        place >= first && place <= last && !furniture.includes(place)
          ? [box]
          : [],
      );

/** Where the text that goes over the end of a page stops on that page and starts on the next one, in units of the two bodies. */
function pageEndOf({ bodies, lines }: CorpusPdf, pageIndex: number) {
  const lineAt = (page: number, place: number | null | undefined) =>
    bodies[page]?.bodyLines.find((line) => line.place === place);
  const last = lineAt(pageIndex, lines[pageIndex]?.runsOnAt);
  const first = lineAt(pageIndex + 1, lines[pageIndex + 1]?.runsInAt);
  return last && first ? { stop: last.end, start: first.start } : null;
}

const placesOf = (text: string, from = 0): number[] =>
  [...text.matchAll(/\S/gu)]
    .map(({ index }) => index)
    .filter((index) => index >= from);

const lengthOf = (text: string) =>
  placesOf(text.replaceAll("\u{ad}", "")).length;

export function paragraphStarts(pdf: CorpusPdf): Sample[] {
  const { record, bodies, lines, md5 } = pdf;
  const pages = {
    at: (pageIndex: number) => {
      const page = record.pages[pageIndex];
      return page && { page, lines: lines[pageIndex]! };
    },
  };
  return bodies.flatMap((body, pageIndex) => {
    const places = placesOf(body.text);
    const pageEnd = pageEndOf(pdf, pageIndex);
    const { blocks } = pageView(pages, { pageIndex, md5, isStart: true });
    let next = 0;
    return blocks.flatMap(({ text, anchor }): Sample[] => {
      const start = next;
      next =
        pageEnd && anchor.hint.endPageIndex !== undefined
          ? places.filter((place) => place < pageEnd.stop).length
          : start + lengthOf(text);
      if (anchor.exact === "") return [];
      const end = start + lengthOf(anchor.exact);
      const first = places[start]!;
      const last = places[Math.min(end, next) - 1]!;
      const head = {
        pageIndex,
        offset: body.offsets[last]!,
        boxes: boxesOf(body, body.places[first]!, body.places[last]!),
      };
      const runs = [head];
      if (end > next) {
        const after = bodies[pageIndex + 1]!;
        const from = placesOf(after.text, pageEnd!.start);
        const until = from[end - next - 1]!;
        runs.push({
          pageIndex: pageIndex + 1,
          offset: after.offsets[until]!,
          boxes: boxesOf(after, after.places[from[0]!]!, after.places[until]!),
        });
      }
      return [
        {
          anchor,
          truth: {
            first: { pageIndex, offset: body.offsets[first]! },
            last: runs.at(-1)!,
            boxes: new Map(
              runs.map((run) => [run.pageIndex, run.boxes] as const),
            ),
          },
        },
      ];
    });
  });
}

const LONGEST = 200;
/** The second half of a character, a mark, or a part of a Korean syllable. */
const GOES_ON = /[\udc00-\udfff\p{M}\u{1160}-\u{11ff}]/u;

/** Moves the ends inward to whole characters. */
export function cut(
  { bodies, md5 }: CorpusPdf,
  pageIndex: number,
  [from, to, shortest = 8]: readonly [
    from: number,
    to: number,
    shortest?: number,
  ],
): Sample | null {
  const body = bodies[pageIndex]!;
  const { text, offsets, places } = body;
  const hasCharacter = (unit: number) =>
    offsets[unit]! >= 0 && /\S/u.test(text[unit]!);
  let start = Math.max(0, from);
  let end = Math.min(text.length, to, start + LONGEST);
  while (start < end && (!hasCharacter(start) || GOES_ON.test(text[start]!)))
    start++;
  while (
    end > start &&
    (!hasCharacter(end - 1) ||
      GOES_ON.test(text[end - 1]!) ||
      GOES_ON.test(text[end] ?? ""))
  )
    end--;
  if (end - start < shortest) return null;
  const { quote, at } = quoteAt(text, [start, end]);
  return {
    anchor: { ...quote, hint: { kind: "pdf", pageIndex, at, md5 } },
    truth: {
      first: { pageIndex, offset: offsets[start]! },
      last: { pageIndex, offset: offsets[end - 1]! },
      boxes: new Map([
        [pageIndex, boxesOf(body, places[start]!, places[end - 1]!)],
      ]),
    },
  };
}

export function acrossPageEnd(
  pdf: CorpusPdf,
  pageIndex: number,
  { before, after }: { readonly before: number; readonly after: number },
): Sample | null {
  const page = pdf.bodies[pageIndex]!;
  const next = pdf.bodies[pageIndex + 1];
  if (next === undefined) return null;
  const pageEnd = pageEndOf(pdf, pageIndex);
  const { stop, start: nextStart } = pageEnd ?? {
    stop: page.text.length,
    start: 0,
  };
  const head = cut(pdf, pageIndex, [stop - before, stop, 1]);
  const tail = cut(pdf, pageIndex + 1, [nextStart, nextStart + after, 1]);
  if (head === null || tail === null) return null;
  const start = page.text.lastIndexOf(head.anchor.exact, stop);
  const end =
    next.text.indexOf(tail.anchor.exact, nextStart) + tail.anchor.exact.length;
  const dividesWord =
    page.page?.lines[pdf.lines[pageIndex]!.runsOnAt ?? -1]?.hyphenDropped;
  const joint = pageEnd === null || dividesWord ? "" : " ";
  return {
    anchor: {
      exact: `${page.text.slice(start, stop)}${joint}${next.text.slice(nextStart, end)}`,
      prefix: head.anchor.prefix,
      suffix: tail.anchor.suffix,
      hint: { ...head.anchor.hint, endPageIndex: pageIndex + 1 },
    },
    truth: {
      first: head.truth.first,
      last: tail.truth.last,
      boxes: new Map([...head.truth.boxes, ...tail.truth.boxes]),
    },
  };
}
