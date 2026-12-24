import type { SeededWork } from "#__fixtures__/in-process.ts";
import type { LibraryScope } from "#contract/library-scope.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

import { printedRecord } from "@zotlit/db/__fixtures__/pdf-page";
import { encodeRecord } from "@zotlit/db/pdf-record";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { layerPdfTexts } from "./pdf-texts.ts";

import {
  fileConfig,
  memoryOpener,
  seedWorksSql,
} from "#__fixtures__/in-process.ts";
import { MY_LIBRARY_SCOPE } from "#contract/library-scope.ts";
import { layerRcRef } from "#worker/connection.ts";
import { PdfTexts } from "#worker/pdf-texts.ts";

const TOKENIZER = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-citing-papers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CITED = "RVERS222";
const TITLE = "Rivers as slow archives of a changing climate";
const REFERENCE = `Marsh A. ${TITLE}. 2014.`;

/** The `text` names the bytes of a PDF: two PDFs of one text are copies. */
interface Pdf {
  readonly itemID: number;
  readonly key: string;
  readonly text: string;
}
type Citing = SeededWork & { readonly pdfs: readonly Pdf[] };

const paper = (
  itemID: number,
  date: string,
  texts: readonly string[],
): Citing => ({
  itemID,
  key: `PAPER22${itemID}`,
  title: `Paper ${itemID}`,
  date,
  pdfs: texts.map((text, at) => ({
    itemID: 10 * itemID + at,
    key: `PDFFL${itemID}2${at + 2}`,
    text,
  })),
});

const keyOf = (itemID: number) => `PAPER22${itemID}`;

const layerLibrary = (papers: readonly Citing[], sql = "") =>
  layerPdfTexts({
    ...fileConfig("/zotero.sqlite", null),
    searchIndex: {
      library: TOKENIZER!,
      version: 1,
      path: join(root, "items.sqlite"),
      pdfTextPath: join(mkdtempSync(join(root, "store-")), "texts.sqlite"),
    },
  }).pipe(
    Layer.provide(
      layerRcRef(
        memoryOpener(
          () => `${seedWorksSql(
            [
              {
                itemID: 1,
                key: CITED,
                title: TITLE,
                date: "2014",
                creators: [["Ada", "Marsh"]],
              },
              ...papers,
            ],
            papers.flatMap(({ itemID: parentItemID, pdfs }) =>
              pdfs.map(({ itemID, key }) => ({
                itemID,
                key,
                parentItemID,
                path: "storage:a.pdf",
                linkMode: 0,
              })),
            ),
          )}
          update itemAttachments set contentType = 'application/pdf';
          ${sql}`,
        ).open,
      ),
    ),
  );

const keepPdf = Effect.fnUntraced(function* (
  { itemID, key, text }: Pdf,
  pages: readonly string[] = ["A page of words.", REFERENCE],
) {
  const texts = yield* PdfTexts;
  yield* texts.keep(
    { itemID, key, libraryID: 1, size: 1, modifiedMs: 1, md5: text },
    {
      parts: encodeRecord(printedRecord(pages.map((line) => [line]))),
      pageCount: pages.length,
      textPages: pages.length,
    },
  );
});

const countIn = Effect.fnUntraced(function* (scope: LibraryScope) {
  const texts = yield* PdfTexts;
  const { counts, settled } = yield* texts.citingPaperCounts({
    scope,
    papers: [CITED],
  });
  return { count: counts.get(CITED) ?? 0, settled };
});

const ALL: LibraryScope = { mode: "all" };

const settledCount = Effect.fnUntraced(function* (scope: LibraryScope) {
  let now = yield* countIn(scope);
  while (!now.settled) now = yield* countIn(scope);
  return now.count;
});

const listIn = Effect.fnUntraced(function* (scope: LibraryScope) {
  const texts = yield* PdfTexts;
  return yield* texts.citingPapers({ scope, paper: CITED });
});

const readAll = Effect.fnUntraced(function* (papers: readonly Citing[]) {
  const texts = yield* PdfTexts;
  yield* texts.library;
  const pdfs = papers.flatMap((each) => each.pdfs);
  for (const pdf of pdfs) yield* keepPdf(pdf);
  yield* texts.progress(
    pdfs.map(({ itemID }) => ({ itemID, file: "read" as const })),
  );
});

describe.skipIf(TOKENIZER === null)("the papers that cite a paper", () => {
  const TWO_PDFS = paper(2, "2020", ["a", "b"]);
  const COPIES = [paper(3, "2021", ["c"]), paper(4, "2021", ["d", "c"])];
  const OTHER = paper(5, "2018", ["e"]);

  it.effect.each([
    {
      rule: "one paper with two PDFs",
      papers: [TWO_PDFS, OTHER],
      listed: [2, 5],
    },
    {
      rule: "two items with one text",
      papers: [OTHER, ...COPIES],
      listed: [3, 5],
    },
    {
      rule: "a paper in the trash",
      papers: [TWO_PDFS, OTHER],
      sql: "insert into deletedItems (itemID) values (5);",
      listed: [2],
    },
    {
      rule: "a PDF in the trash",
      papers: [TWO_PDFS, OTHER],
      sql: "insert into deletedItems (itemID) values (50);",
      listed: [2],
    },
  ])(
    "counts and lists each once, newest first: $rule",
    ({ papers, sql, listed }) =>
      Effect.gen(function* () {
        yield* readAll(papers);
        const count = yield* settledCount(ALL);
        const list = yield* listIn(ALL);
        expect(list.map(({ indexedKey }) => indexedKey)).toEqual(
          listed.map(keyOf),
        );
        expect(count).toBe(listed.length);
      }).pipe(Effect.provide(layerLibrary(papers, sql))),
  );

  it.effect(
    "leaves out the papers of a library that the search does not read",
    () => {
      const papers = [TWO_PDFS, OTHER];
      return Effect.gen(function* () {
        yield* readAll(papers);
        const everywhere = yield* settledCount(ALL);
        expect(everywhere).toBe(2);
        const mine = yield* settledCount(MY_LIBRARY_SCOPE);
        expect(mine).toBe(1);
        const [listed, ...others] = yield* listIn(ALL);
        expect([listed, ...others].map((each) => each?.attachmentKey)).toEqual([
          "PDFFL222",
          "PDFFL522g7",
        ]);
        const own = yield* listIn(MY_LIBRARY_SCOPE);
        expect(own).toEqual([listed]);
      }).pipe(
        Effect.provide(
          layerLibrary(
            papers,
            `insert into libraries (libraryID, type) values (2, 'group');
          insert into groups (groupID, libraryID, name, description, version) values (7, 2, 'Lab', '', 1);
          update items set libraryID = 2 where itemID in (5, 50);`,
          ),
        ),
      );
    },
  );

  it.effect(
    "gives the words of a reference that goes over a page end, whole or in a word",
    () => {
      const papers = [paper(2, "2020", ["a"]), paper(3, "2019", ["b"])];
      const [whole, inWord] = papers.map(({ pdfs }) => pdfs[0]!);
      return Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* keepPdf(whole!, [
          "A page of words.",
          "Marsh A. Rivers as slow",
          "archives of a changing climate. 2014.",
        ]);
        yield* keepPdf(inWord!, [
          "Marsh A. Rivers as slow archi\u{ad}",
          "ves of a changing climate. 2014.",
        ]);
        yield* texts.progress([]);
        yield* settledCount(ALL);
        const list = yield* listIn(ALL);
        expect(
          list.map(({ pageIndex, text: { text, ranges } }) => ({
            pageIndex,
            words: ranges.map(([start, end]) => text.slice(start, end)),
          })),
        ).toEqual([
          {
            pageIndex: 1,
            words: ["Rivers as slow\narchives of a changing climate"],
          },
          {
            pageIndex: 0,
            words: ["Rivers as slow archi\u{ad}ves of a changing climate"],
          },
        ]);
      }).pipe(Effect.provide(layerLibrary(papers)));
    },
  );

  it.effect(
    "says that the counts are not complete until each PDF is read and matched",
    () => {
      const papers = [TWO_PDFS, OTHER];
      const [first, , last] = papers.flatMap(({ pdfs }) => pdfs);
      const steps = Effect.replicateEffect(Effect.yieldNow, 200);
      return Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* keepPdf(first!);
        yield* texts.progress([
          { itemID: first!.itemID, file: "read" },
          { itemID: last!.itemID, file: "unread" },
        ]);
        yield* steps;
        const early = yield* countIn(ALL);
        expect(early).toEqual({ count: 1, settled: false });

        yield* keepPdf(last!);
        yield* texts.progress([
          { itemID: first!.itemID, file: "read" },
          { itemID: last!.itemID, file: "read" },
        ]);
        const read = yield* countIn(ALL);
        expect(read.settled).toBe(false);
        const count = yield* settledCount(ALL);
        expect(count).toBe(2);
      }).pipe(Effect.provide(layerLibrary(papers)));
    },
  );
});
