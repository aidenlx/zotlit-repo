import type { Rect } from "#chars.ts";

import {
  furnitureLinesByPage,
  NEAR_PAGES,
} from "@zotlit/db/pdf-text/furniture";
import { seamBetween } from "@zotlit/db/pdf-text/page-seam";

import { median } from "#printed-lines.ts";
import { rectOf, tenth } from "#record/source.ts";

export interface PdfJsTextItem {
  readonly str: string;
  readonly dir: string;
  readonly transform: readonly number[];
  readonly width: number;
  readonly height: number;
  readonly hasEOL: boolean;
}

export interface PageOfItems {
  readonly items: readonly PdfJsTextItem[];
  readonly view: readonly number[];
  readonly rotate: number;
}

interface ReadingPlace {
  readonly alongLine: number;
  readonly baseline: number;
}

interface PlacedItem extends ReadingPlace {
  readonly length: number;
  readonly box: Rect;
  readonly fontSize: number;
  readonly rotation: number;
  readonly isVertical: boolean;
}

type Matrix = readonly [
  a: number,
  b: number,
  c: number,
  d: number,
  x: number,
  y: number,
];

function readingPlace({ dir, transform }: PdfJsTextItem): ReadingPlace {
  const [a, b, , , x, y] = transform as Matrix;
  const angle = Math.atan2(b, a) - (dir === "ttb" ? Math.PI / 2 : 0);
  return {
    alongLine: x * Math.cos(angle) + y * Math.sin(angle),
    baseline: y * Math.cos(angle) - x * Math.sin(angle),
  };
}

function placedItem(item: PdfJsTextItem): PlacedItem {
  const { str, dir, transform, width, height } = item;
  const [a, b, , , x, y] = transform as Matrix;
  const isVertical = dir === "ttb";
  const [left, bottom, right, top] = isVertical
    ? [-width / 2, -height, width / 2, 0]
    : [0, 0, width, height];
  const angle = Math.atan2(b, a);
  const corner = (along: number, up: number): [x: number, y: number] => [
    x + along * Math.cos(angle) - up * Math.sin(angle),
    y + along * Math.sin(angle) + up * Math.cos(angle),
  ];
  const [x1, y1] = corner(left, bottom);
  const [x2, y2] = corner(right, top);
  return {
    ...readingPlace(item),
    length: str.length,
    box: [
      Math.min(x1, x2),
      Math.min(y1, y2),
      Math.max(x1, x2),
      Math.max(y1, y2),
    ],
    fontSize: isVertical ? width : height,
    rotation: (Math.round((angle * 180) / Math.PI) + 360) % 360,
    isVertical,
  };
}

const SAME_BASELINE = 0.01;

const goesBackOnAnotherBaseline = (
  item: PlacedItem,
  next: PlacedItem,
): boolean =>
  next.alongLine < item.alongLine &&
  Math.abs(next.baseline - item.baseline) > SAME_BASELINE;

function isSameLine(item: PlacedItem, next: PlacedItem): boolean {
  if (item.rotation !== next.rotation) return false;
  if (goesBackOnAnotherBaseline(item, next)) return false;
  const runsAcross = (item.rotation % 180 === 0) !== item.isVertical;
  const [low, high] = runsAcross ? ([1, 3] as const) : ([0, 2] as const);
  return (
    Math.min(item.box[high], next.box[high]) >=
    Math.max(item.box[low], next.box[low])
  );
}

interface ItemLine {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly box: Rect;
  readonly fontSize: number;
  readonly rotation: number;
}

/** A file can draw the digits of a page number from right to left, each as its own item. */
const textInReadingOrder = (items: readonly PdfJsTextItem[]): string =>
  items
    .map((item) => ({ str: item.str, at: readingPlace(item).alongLine }))
    .toSorted((a, b) => a.at - b.at)
    .map(({ str }) => str)
    .join("");

const medianCharacterSize = (placed: readonly PlacedItem[]): number =>
  tenth(
    median(
      placed.flatMap(({ fontSize, length }) =>
        Array.from({ length }, () => fontSize),
      ),
    ),
  );

const itemLine = (
  items: readonly PdfJsTextItem[],
  {
    start,
    end,
    placed,
  }: Pick<ItemLine, "start" | "end"> & {
    readonly placed: readonly PlacedItem[];
  },
): ItemLine => ({
  start,
  end,
  text: textInReadingOrder(items.slice(start, end)),
  box: [
    Math.min(...placed.map(({ box }) => box[0])),
    Math.min(...placed.map(({ box }) => box[1])),
    Math.max(...placed.map(({ box }) => box[2])),
    Math.max(...placed.map(({ box }) => box[3])),
  ],
  fontSize: medianCharacterSize(placed),
  rotation: placed[0]!.rotation,
});

function linesOfItems(items: readonly PdfJsTextItem[]): ItemLine[] {
  const lines: ItemLine[] = [];
  let start = 0;
  let placed: PlacedItem[] = [];
  const endLine = (end: number) => {
    if (placed.length === 0) return;
    lines.push(itemLine(items, { start, end, placed }));
    start = end;
    placed = [];
  };
  for (const [at, item] of items.entries()) {
    if (item.str.trim() !== "") {
      const next = placedItem(item);
      const last = placed.at(-1);
      if (last !== undefined && !isSameLine(last, next)) endLine(at);
      placed.push(next);
    }
    if (item.hasEOL) endLine(at + 1);
  }
  endLine(items.length);
  return lines;
}

interface BodyLine extends ItemLine {
  readonly place: number;
  readonly endsParagraph: boolean;
}

interface PageText {
  readonly furniture: readonly ItemLine[];
  readonly body: readonly BodyLine[];
}

const isInNextColumn = (line: ItemLine, next: ItemLine): boolean =>
  next.box[1] > line.box[1];

const changesSizeOrColumn = (
  line: ItemLine,
  next: ItemLine | undefined,
): boolean =>
  next === undefined ||
  next.fontSize !== line.fontSize ||
  isInNextColumn(line, next);

function textByPage(pages: readonly PageOfItems[]): PageText[] {
  const linesOfPages = pages.map(({ items }) => linesOfItems(items));
  const furniture = furnitureLinesByPage(
    pages.map(({ view, rotate }, page) => ({
      status: "read",
      view: rectOf(view),
      rotate,
      lines: linesOfPages[page]!,
    })),
  );
  return linesOfPages.map((lines, page) => {
    const placed = lines.map((line, place) => ({ ...line, place }));
    const isFurniture = ({ place }: { readonly place: number }) =>
      furniture[page]!.includes(place);
    const body = placed.filter((line) => !isFurniture(line));
    return {
      furniture: placed.filter(isFurniture),
      body: body.map((line, at) => ({
        ...line,
        endsParagraph: changesSizeOrColumn(line, body[at + 1]),
      })),
    };
  });
}

export interface PageEndReading {
  readonly before: Set<number>;
  readonly after: Set<number>;
}

const itemsOf = (lines: readonly ItemLine[]): Set<number> =>
  new Set(
    lines.flatMap(({ start, end }) =>
      Array.from({ length: end - start }, (_, at) => start + at),
    ),
  );

function pageEndReadings(page: PageText, nextPage: PageText): PageEndReading[] {
  const readingPast = (
    passedBefore: readonly ItemLine[],
    passedAfter: readonly ItemLine[],
  ): PageEndReading => ({
    before: itemsOf([...page.furniture, ...passedBefore]),
    after: itemsOf([...nextPage.furniture, ...passedAfter]),
  });
  const asPrinted = readingPast([], []);
  const seam = seamBetween(page.body, nextPage.body);
  if (seam === null) return [asPrinted];
  const passedBefore = page.body.filter(({ place }) => place > seam.runsOnAt);
  const passedAfter = nextPage.body.filter(
    ({ place }) => place < seam.runsInAt,
  );
  return passedBefore.length + passedAfter.length === 0
    ? [asPrinted]
    : [readingPast(passedBefore, passedAfter), asPrinted];
}

const BLOCK_PAGES = 24;

/** One answer for each page that has a next one. */
export function pageEndsInBlocks(
  pages: readonly Promise<PageOfItems>[],
): Promise<PageEndReading[]>[] {
  const blocks = Array.from(
    { length: Math.ceil(pages.length / BLOCK_PAGES) },
    async (_, block) => {
      const start = block * BLOCK_PAGES;
      const from = Math.max(0, start - NEAR_PAGES);
      const near = await Promise.all(
        pages.slice(from, start + BLOCK_PAGES + NEAR_PAGES),
      );
      return textByPage(near).slice(start - from);
    },
  );
  const textOf = async (page: number): Promise<PageText> =>
    (await blocks[Math.floor(page / BLOCK_PAGES)]!)[page % BLOCK_PAGES]!;
  return pages
    .slice(1)
    .map(async (_, page) =>
      pageEndReadings(...(await Promise.all([textOf(page), textOf(page + 1)]))),
    );
}
