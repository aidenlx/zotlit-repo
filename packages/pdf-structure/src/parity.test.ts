import type { Rect, ZoteroChar } from "#chars.ts";
import type { Oracle } from "#oracle/ask-zotero.ts";
import type { PdfPosition } from "#sort-index.ts";
import type { RangeEnd, RangeStep } from "#text-selection.ts";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ANNOTATIONS,
  ASSET_DIR,
  ATTACHMENTS,
  PARITY_PDFS,
} from "@zotlit/scripts/fixture/spec";
import type { SelectionPages } from "@zotlit/zotero-pdf-structure/oracle";
import * as zotero from "@zotlit/zotero-pdf-structure/oracle";

import { structureChars } from "#chars.ts";
import { askZotero } from "#oracle/ask-zotero.ts";
import { PdfTextStructure } from "#session.ts";
import { computeSortIndex } from "#sort-index.ts";
import {
  adjustRange,
  annotatableText,
  offsetsByRects,
  textRange,
} from "#text-selection.ts";

const oracles = new Map<string, Promise<Oracle>>();

function oracleOf(asset: string): Promise<Oracle> {
  const pending = oracles.get(asset) ?? askZotero(join(ASSET_DIR, asset));
  oracles.set(asset, pending);
  return pending;
}

const zoteroChars = (chars: readonly zotero.ZoteroChar[]): ZoteroChar[] =>
  chars.map((char) => ({ ...char, clipped: false }));

const PDFS = [
  "rougier-2014/rougier-2014.pdf",
  "ioannidis-2005/ioannidis-2005.pdf",
  "sakimas-song/sakimas-song.pdf",
  ...PARITY_PDFS.map(({ asset }) => asset),
];

const withTextLayer = () =>
  PDFS.filter(
    (asset) =>
      !PARITY_PDFS.some(
        (pdf) => pdf.asset === asset && pdf.branches.includes("no-text-layer"),
      ),
  );

describe("Structured Characters and Page Labels", () => {
  it.each(withTextLayer())(
    "match Zotero's Structured Characters on %s",
    async (asset) => {
      const { pages } = await oracleOf(asset);
      for (const [pageIndex, page] of pages.entries()) {
        const { chars } = structureChars(
          pageIndex,
          page.viewBox,
          zoteroChars(page.chars),
        );
        expect(chars).toEqual(
          page.structured.map((char) => ({ ...char, clipped: false })),
        );
      }
    },
    180_000,
  );

  it.each(PDFS)(
    "match Zotero's Page Labels on %s",
    async (asset) => {
      const oracle = await oracleOf(asset);
      const structure = new PdfTextStructure({
        numPages: oracle.numPages,
        getViewBox: (pageIndex) =>
          Promise.resolve(oracle.pages[pageIndex]!.viewBox),
        getChars: (pageIndex) =>
          Promise.resolve(zoteroChars(oracle.pages[pageIndex]!.chars)),
        getCatalogPageLabels: () => Promise.resolve(oracle.catalogPageLabels),
      });

      expect(await structure.pageLabels()).toEqual(oracle.pageLabels);
    },
    180_000,
  );
});

describe("the Sort Index", () => {
  it("reproduces every Sort Index Zotero wrote into the Fixture", async () => {
    const attachment = ATTACHMENTS.find(({ key }) => key === "RGRPDF24")!;
    type RecordedPdfAnnotation = (typeof ANNOTATIONS)[number] & {
      position: PdfPosition;
    };
    const recorded = ANNOTATIONS.filter(
      (annotation): annotation is RecordedPdfAnnotation =>
        annotation.parentItemID === attachment.itemID &&
        "pageIndex" in annotation.position,
    );
    const oracle = await oracleOf(attachment.sourceAsset!);

    const computed = recorded.map(({ key, position }) => {
      const page = oracle.pages[position.pageIndex]!;
      const structured = structureChars(
        position.pageIndex,
        page.viewBox,
        zoteroChars(page.chars),
      );
      return `${key} ${computeSortIndex(structured, position)}`;
    });

    expect(recorded.length).toBeGreaterThan(0);
    expect(computed).toEqual(
      recorded.map(({ key, sortIndex }) => `${key} ${sortIndex}`),
    );
  }, 180_000);
});

describe("the parity PDFs the Fixture declares", () => {
  it.each(PARITY_PDFS)(
    "exercise the branches $branches",
    async ({ asset }) => {
      const [page] = (await oracleOf(asset)).pages;
      const chars = structureChars(
        0,
        page!.viewBox,
        zoteroChars(page!.chars),
      ).chars;

      const branches = new Set<string>();
      if (chars.length === 0) branches.add("no-text-layer");
      if (chars.some(({ rotation }) => rotation === 90))
        branches.add("rotation");
      if (chars.some(({ c, u }) => c.length > 1 && u.length === 1)) {
        branches.add("ligature");
      }
      const columnSplitX = 195;
      const columns = new Set(
        chars
          .filter(({ rotation }) => rotation === 0)
          .map(({ rect }) => (rect[0] < columnSplitX ? "left" : "right")),
      );
      if (columns.size === 2) branches.add("multi-column");

      expect([...branches].sort()).toEqual(
        PARITY_PDFS.find((pdf) => pdf.asset === asset)!.branches.toSorted(),
      );
    },
    180_000,
  );
});

describe("text ranges", () => {
  const pairs = (charCount: number) =>
    Array.from({ length: 40 }, (_, i) => [
      (i * 37) % (charCount + 1),
      (i * 91 + 13) % (charCount + 1),
    ]);

  it.each(withTextLayer())(
    "match Zotero's ranges on %s",
    async (asset) => {
      const oracle = await oracleOf(asset);
      const got: string[] = [];
      const want: string[] = [];

      for (const [pageIndex, page] of oracle.pages.entries()) {
        const { chars } = structureChars(
          pageIndex,
          page.viewBox,
          zoteroChars(page.chars),
        );
        if (chars.length === 0) continue;
        for (const [anchor, head] of pairs(chars.length)) {
          const where = `${asset} page ${pageIndex} ${anchor}-${head}`;
          const expected = zotero.extractRange({
            chars,
            pageIndex,
            anchor: anchor!,
            head: head!,
          })!;
          const range = textRange(chars, anchor!, head!);
          got.push(`${where} ${JSON.stringify(range.rects)} ${range.text}`);
          want.push(
            `${where} ${JSON.stringify(expected.position.rects)} ${expected.text}`,
          );
          if (range.rects.length === 0) continue;

          const byRects = zotero.extractRangeByRects({
            chars,
            pageIndex,
            rects: range.rects,
          });
          got.push(
            `${where} ${JSON.stringify(offsetsByRects(chars, range.rects))}`,
          );
          want.push(
            `${where} ${JSON.stringify(byRects && { from: byRects.from, to: byRects.to })}`,
          );
        }
      }

      expect(got.length).toBeGreaterThan(0);
      expect(got).toEqual(want);
    },
    180_000,
  );
});

const printedLines = (...lines: string[]): ZoteroChar[] =>
  lines.flatMap((text, row) =>
    Array.from(text, (c, at) => {
      const [x, y] = [72 + at * 10, 700 - row * 14];
      return {
        c,
        u: c,
        rect: [x, y, x + 10, y + 10] as const,
        fontSize: 10,
        fontName: "Song",
        rotation: 0,
        baseline: y + 2,
        clipped: false,
      };
    }),
  );

describe("the text of wrapped lines", () => {
  it.each([
    {
      language: "Chinese",
      lines: ["河流保存着土地的记", "忆并把它带到大海里"],
      theirText: "河流保存着土地的记 忆并把它带到大海里",
      ourText: "河流保存着土地的记忆并把它带到大海里",
    },
    {
      language: "Korean",
      lines: ["강은땅의기억을", "바다로가져간다"],
      theirText: "강은땅의기억을 바다로가져간다",
      ourText: "강은땅의기억을 바다로가져간다",
    },
  ])(
    "has Zotero's rectangles, and its space only where $language has one",
    async ({ lines, theirText, ourText }) => {
      const { chars } = structureChars(
        0,
        [0, 0, 612, 792],
        printedLines(...lines),
      );
      const theirs = zotero.extractRange({
        chars,
        pageIndex: 0,
        anchor: 0,
        head: chars.length,
      })!;
      const ours = textRange(chars, 0, chars.length);

      expect(ours.rects).toEqual(theirs.position.rects);
      expect([theirs.text, ours.text]).toEqual([theirText, ourText]);
    },
  );
});

describe("the annotation of a selection between two ends", () => {
  it.each(withTextLayer())(
    "has Zotero's text, rectangles and Sort Index on %s",
    async (asset) => {
      const oracle = await oracleOf(asset);
      const pages = oracle.pages.map((page, pageIndex) =>
        structureChars(pageIndex, page.viewBox, zoteroChars(page.chars)),
      );
      const round = (rects: readonly Rect[] | undefined) =>
        rects?.map((rect) => rect.map((value) => +value.toFixed(3))) ?? null;
      const got: string[] = [];
      const want: string[] = [];

      for (const [pageIndex, page] of pages.entries()) {
        const next = pages[pageIndex + 1];
        for (let i = 0; i < 12; i++) {
          const from = (i * 53) % Math.max(page.chars.length, 1);
          const onNext = i % 3 === 0 && next !== undefined;
          const to = onNext
            ? (i * 29 + 5) % (next.chars.length + 1)
            : Math.min(page.chars.length, from + 1 + ((i * 29) % 400));
          const [first, second] = zotero.getSelectionRanges(
            Object.fromEntries(pages.entries()),
            { pageIndex, offset: from },
            { pageIndex: onNext ? pageIndex + 1 : pageIndex, offset: to },
          );
          if (!first || first.collapsed || second?.collapsed) continue;
          const ours = annotatableText([
            {
              pageIndex,
              ...textRange(page.chars, from, onNext ? page.chars.length : to),
            },
            ...(onNext
              ? [
                  {
                    pageIndex: pageIndex + 1,
                    ...textRange(next.chars, 0, to),
                  },
                ]
              : []),
          ])?.selected;
          const where = `${asset} page ${pageIndex} ${from}-${to}`;
          got.push(
            `${where} ${JSON.stringify([
              ours?.text,
              round(ours?.rects),
              round(ours?.nextPageRects),
              ours && computeSortIndex(page, ours),
            ])}`,
          );
          want.push(
            `${where} ${JSON.stringify([
              [first, ...(second ? [second] : [])]
                .map(({ text }) => text)
                .join(" "),
              round(first.position.rects),
              round(second?.position.rects),
              first.sortIndex,
            ])}`,
          );
        }
      }

      expect(got.length).toBeGreaterThan(0);
      expect(got).toEqual(want);
    },
    180_000,
  );
});

describe("dragged range ends", () => {
  it.each(withTextLayer())(
    "match Zotero's pointer path on %s",
    async (asset) => {
      const oracle = await oracleOf(asset);
      const pages = oracle.pages.map((page, pageIndex) =>
        structureChars(pageIndex, page.viewBox, zoteroChars(page.chars)),
      );
      const byIndex = new Map(pages.map((page) => [page.pageIndex, page]));
      const round = (rects: readonly Rect[]) =>
        JSON.stringify(rects.map((rect) => rect.map((v) => +v.toFixed(3))));
      const got: string[] = [];
      const want: string[] = [];

      for (const { pageIndex, chars } of pages) {
        if (chars.length < 2) continue;
        const next = byIndex.get(pageIndex + 1)?.chars ?? [];
        for (let i = 0; i < 12; i++) {
          const from = (i * 53) % (chars.length - 1);
          const to = Math.min(chars.length, from + 1 + ((i * 29) % 60));
          const position = {
            pageIndex,
            rects: textRange(chars, from, to).rects,
          };
          const targets = [
            ...[3, 17, 41].map((step) => ({
              pageIndex,
              char: chars[(from + i * step) % chars.length]!,
            })),
            ...(next.length > 0
              ? [{ pageIndex: pageIndex + 1, char: next[i % next.length]! }]
              : []),
          ];
          for (const { pageIndex: on, char } of targets) {
            for (const [dx, dy] of [
              [0.2, 0.5],
              [0.8, 0.5],
              [1.4, -0.3],
            ] as const) {
              const [x1, y1, x2, y2] = char.rect;
              const x = x1 + (x2 - x1) * dx;
              const y = y1 + (y2 - y1) * dy;
              for (const end of ["start", "end"] as RangeEnd[]) {
                const expected = zoteroDrag({
                  pages: Object.fromEntries(
                    [pageIndex, pageIndex + 1].flatMap((index) => {
                      const page = byIndex.get(index);
                      return page ? [[index, page]] : [];
                    }),
                  ),
                  position,
                  end,
                  head: { pageIndex: on, rects: [[x, y, x, y]] },
                });
                if (!expected) continue;
                const where = `${asset} page ${pageIndex} ${from}-${to} ${end} to ${on} ${x},${y}`;
                const adjusted = adjustRange(
                  { position, end, point: { pageIndex: on, x, y } },
                  byIndex,
                );
                const kept =
                  adjusted !== null &&
                  round(adjusted.rects) === round(position.rects);
                const shape = (rects: readonly Rect[], next: readonly Rect[]) =>
                  kept ? "" : `${round(rects)} ${round(next)} `;
                got.push(
                  `${where} ${adjusted && `${shape(adjusted.rects, adjusted.nextPageRects ?? [])}${adjusted.text}`}`,
                );
                want.push(
                  `${where} ${shape(expected.rects, expected.nextPageRects)}${expected.text}`,
                );
              }
            }
          }
        }
      }

      expect(got.length).toBeGreaterThan(0);
      expect(got).toEqual(want);
    },
    180_000,
  );
});

describe("stepped range ends", () => {
  it.each(withTextLayer())(
    "match Zotero's key path on %s",
    async (asset) => {
      const oracle = await oracleOf(asset);
      const pages = oracle.pages.map((page, pageIndex) =>
        structureChars(pageIndex, page.viewBox, zoteroChars(page.chars)),
      );
      const byIndex = new Map(pages.map((page) => [page.pageIndex, page]));
      const round = (rects: readonly Rect[]) =>
        JSON.stringify(rects.map((rect) => rect.map((v) => +v.toFixed(3))));
      const got: string[] = [];
      const want: string[] = [];

      for (const { pageIndex, chars } of pages) {
        if (chars.length < 2) continue;
        const spans = [
          [0, Math.min(chars.length, 7)],
          [Math.max(0, chars.length - 5), chars.length],
          ...Array.from({ length: 16 }, (_, i) => {
            const from = (i * 53) % (chars.length - 1);
            return [from, Math.min(chars.length, from + 1 + ((i * 29) % 60))];
          }),
        ];
        for (const [from, to] of spans) {
          const position = {
            pageIndex,
            rects: textRange(chars, from!, to!).rects,
          };
          for (const end of ["start", "end"] as RangeEnd[]) {
            for (const step of ["left", "right", "up", "down"] as const) {
              const expected = zoteroDrag({
                pages: Object.fromEntries(
                  [pageIndex - 1, pageIndex, pageIndex + 1].flatMap((index) => {
                    const page = byIndex.get(index);
                    return page ? [[index, page]] : [];
                  }),
                ),
                position,
                end,
                head: step,
              });
              const adjusted = adjustRange({ position, end, step }, byIndex);
              const [reread] = zotero.getSelectionRangesByPosition(
                Object.fromEntries([[pageIndex, byIndex.get(pageIndex)!]]),
                position,
              );
              const said = (
                answer: {
                  rects: readonly Rect[];
                  nextPageRects?: readonly Rect[];
                  text: string;
                } | null,
              ) =>
                answer === null ||
                ((answer.nextPageRects?.length ?? 0) === 0 &&
                  (round(answer.rects) === round(position.rects) ||
                    round(answer.rects) ===
                      round(reread?.position.rects ?? [])))
                  ? "unchanged"
                  : `${round(answer.rects)} ${round(answer.nextPageRects ?? [])} ${answer.text}`;
              const where = `${asset} page ${pageIndex} ${from}-${to} ${end} ${step}`;
              got.push(`${where} ${said(adjusted)}`);
              want.push(`${where} ${said(expected)}`);
            }
          }
        }
      }

      expect(got.length).toBeGreaterThan(0);
      expect(got).toEqual(want);
    },
    180_000,
  );
});

function zoteroDrag({
  pages,
  position,
  end,
  head,
}: {
  pages: SelectionPages;
  position: { pageIndex: number; rects: Rect[] };
  end: RangeEnd;
  head: { pageIndex: number; rects: Rect[] } | RangeStep;
}): { rects: Rect[]; nextPageRects: Rect[]; text: string } | null {
  let ranges = zotero.getSelectionRangesByPosition(pages, position);
  if (ranges.length === 0) return null;
  if (end === "start") ranges = zotero.getReversedSelectionRanges(ranges);
  const moved = zotero
    .getModifiedSelectionRanges(pages, ranges, head)
    .filter((range) => range.position.rects.length > 0)
    .toSorted((a, b) => a.position.pageIndex - b.position.pageIndex);
  const [first, second] = moved;
  if (
    !first ||
    first.collapsed ||
    first.position.pageIndex !== position.pageIndex
  )
    return null;
  const anchorRange = moved.find((range) => range.anchor);
  const headRange = moved.find((range) => range.head);
  if (
    anchorRange &&
    headRange &&
    (anchorRange.position.pageIndex === headRange.position.pageIndex
      ? end === "end"
        ? headRange.headOffset <= anchorRange.anchorOffset
        : headRange.headOffset >= anchorRange.anchorOffset
      : end === "end"
        ? headRange.position.pageIndex < anchorRange.position.pageIndex
        : headRange.position.pageIndex > anchorRange.position.pageIndex)
  )
    return null;
  return {
    rects: first.position.rects,
    nextPageRects: second?.position.rects ?? [],
    text: second ? `${first.text} ${second.text}` : first.text,
  };
}
