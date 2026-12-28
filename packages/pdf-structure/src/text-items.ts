import type { Rect } from "#chars.ts";

import type { PrintedPage } from "@zotlit/db/pdf-text/furniture";
import {
  furnitureLinesByPage,
  NEAR_PAGES,
} from "@zotlit/db/pdf-text/furniture";

import { rectOf } from "#record/source.ts";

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
  const { dir, transform, width, height } = item;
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
  readonly placed: readonly PlacedItem[];
}

function linesOfItems(items: readonly PdfJsTextItem[]): ItemLine[] {
  const lines: ItemLine[] = [];
  let start = 0;
  let placed: PlacedItem[] = [];
  const endLine = (end: number) => {
    if (placed.length === 0) return;
    lines.push({ start, end, placed });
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

/** A file can draw the digits of a page number from right to left, each as its own item. */
const textInReadingOrder = (items: readonly PdfJsTextItem[]): string =>
  items
    .map((item) => ({ str: item.str, at: readingPlace(item).alongLine }))
    .toSorted((a, b) => a.at - b.at)
    .map(({ str }) => str)
    .join("");

const printedPage = (
  { items, view, rotate }: PageOfItems,
  lines: readonly ItemLine[],
): PrintedPage => ({
  status: "read",
  view: rectOf(view),
  rotate,
  lines: lines.map(({ start, end, placed }) => ({
    text: textInReadingOrder(items.slice(start, end)),
    box: [
      Math.min(...placed.map(({ box }) => box[0])),
      Math.min(...placed.map(({ box }) => box[1])),
      Math.max(...placed.map(({ box }) => box[2])),
      Math.max(...placed.map(({ box }) => box[3])),
    ],
    fontSize: Math.max(...placed.map(({ fontSize }) => fontSize)),
    rotation: placed[0]!.rotation,
  })),
});

export function furnitureItemsByPage(
  pages: readonly PageOfItems[],
): Set<number>[] {
  const linesOfPages = pages.map(({ items }) => linesOfItems(items));
  const furniture = furnitureLinesByPage(
    pages.map((page, at) => printedPage(page, linesOfPages[at]!)),
  );
  return furniture.map(
    (places, page) =>
      new Set(
        places.flatMap((place) => {
          const { start, end } = linesOfPages[page]![place]!;
          return Array.from({ length: end - start }, (_, at) => start + at);
        }),
      ),
  );
}

const BLOCK_PAGES = 24;

export function furnitureItemsInBlocks(
  pages: readonly Promise<PageOfItems>[],
): Promise<Set<number>>[] {
  const blocks = Array.from(
    { length: Math.ceil(pages.length / BLOCK_PAGES) },
    async (_, block) => {
      const start = block * BLOCK_PAGES;
      const from = Math.max(0, start - NEAR_PAGES);
      const near = await Promise.all(
        pages.slice(from, start + BLOCK_PAGES + NEAR_PAGES),
      );
      return furnitureItemsByPage(near).slice(start - from);
    },
  );
  return pages.map(async (_, page) => {
    const block = await blocks[Math.floor(page / BLOCK_PAGES)]!;
    return block[page % BLOCK_PAGES]!;
  });
}
