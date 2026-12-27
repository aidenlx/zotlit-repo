import type { SeededWork } from "#__fixtures__/in-process.ts";
import type { LibraryScope } from "#contract/library-scope.ts";
import type { CitationPair } from "#contract/rpc.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll } from "vitest";

import { printedRecord } from "@zotlit/db/__fixtures__/pdf-page";
import { encodeRecord } from "@zotlit/db/pdf-record";
import type { FileStamp } from "@zotlit/db/pdf-text";
import { NO_PDF_TEXT } from "@zotlit/item-query";
import type { CitationsRequest } from "@zotlit/item-query";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { stampOf } from "./file-stamp.ts";
import { layerPdfTexts } from "./pdf-texts.ts";

import {
  fileConfig,
  memoryOpener,
  seedWorksSql,
} from "#__fixtures__/in-process.ts";
import { MY_LIBRARY_SCOPE } from "#contract/library-scope.ts";
import { Connection, layerRcRef } from "#worker/connection.ts";
import { PdfTexts } from "#worker/pdf-texts.ts";

const TOKENIZER = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-citing-papers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CITED = "RVERS222";
const TITLE = "Rivers as slow archives of a changing climate";
const REFERENCE = `Marsh A. ${TITLE}. 2014.`;

interface Pdf {
  readonly itemID: number;
  readonly key: string;
  readonly md5: string;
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
  pdfs: texts.map((md5, at) => ({
    itemID: 10 * itemID + at,
    key: `PDFFL${itemID}2${at + 2}`,
    md5,
  })),
});

const keyOf = (itemID: number) => `PAPER22${itemID}`;

const FIVE_IN_A_GROUP = `
  insert into libraries (libraryID, type) values (2, 'group');
  insert into groups (groupID, libraryID, name, description, version) values (7, 2, 'Lab', '', 1);
  update items set libraryID = 2 where itemID in (5, 50);`;

const layerLibrary = (
  papers: readonly Citing[],
  sql: string | ((opened: number) => string) = "",
  dataDir = mkdtempSync(join(root, "zotero-")),
) =>
  layerPdfTexts({
    ...fileConfig(join(dataDir, "zotero.sqlite"), null),
    baseAttachmentPath: join(dataDir, "linked"),
    searchIndex: {
      library: TOKENIZER!,
      version: 1,
      path: join(dataDir, "items.sqlite"),
      pdfTextPath: join(dataDir, "texts.sqlite"),
    },
  }).pipe(
    Layer.provideMerge(
      layerRcRef(
        memoryOpener(
          (opened) => `${seedWorksSql(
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
          ${typeof sql === "string" ? sql : sql(opened)}`,
        ).open,
      ),
    ),
  );

type PageLines = string | readonly string[];

const keepPdf = Effect.fnUntraced(function* (
  { itemID, key, md5 }: Pdf,
  pages: readonly PageLines[] = ["A page of words.", REFERENCE],
  stamp: FileStamp = { size: 1, modifiedMs: 1 },
) {
  const texts = yield* PdfTexts;
  yield* texts.keep(
    { itemID, key, libraryID: 1, ...stamp, md5 },
    {
      parts: encodeRecord(printedRecord(pages.map((lines) => [lines].flat()))),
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

const listIn = Effect.fnUntraced(function* (
  scope: LibraryScope,
  cited: string = CITED,
) {
  const texts = yield* PdfTexts;
  return yield* texts.citingPapers({ scope, paper: cited });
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

const steps = Effect.replicateEffect(Effect.yieldNow, 200);

const followEvents = Effect.gen(function* () {
  const texts = yield* PdfTexts;
  const events: string[] = [];
  yield* texts.changes!.pipe(
    Stream.runForEach(({ _tag }) => Effect.sync(() => events.push(_tag))),
    Effect.forkScoped,
  );
  yield* steps;
  return events;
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
        expect(
          [listed, ...others].map((each) => each?.place.attachmentKey),
        ).toEqual(["PDFFL222", "PDFFL522g7"]);
        const own = yield* listIn(MY_LIBRARY_SCOPE);
        expect(own).toEqual([listed]);
      }).pipe(Effect.provide(layerLibrary(papers, FIVE_IN_A_GROUP)));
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
          `${"A line of other words. ".repeat(9)}Marsh A. Rivers as slow`,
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
          list.map(
            ({
              place: {
                _tag,
                pageIndex,
                text: { text, ranges },
              },
            }) => ({
              _tag,
              pageIndex,
              words: ranges.map(([start, end]) => text.slice(start, end)),
            }),
          ),
        ).toEqual([
          {
            _tag: "Reference",
            pageIndex: 1,
            words: ["Rivers as slow\narchives of a changing climate"],
          },
          {
            _tag: "Reference",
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
      return Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const events = yield* followEvents;
        yield* texts.library;
        yield* keepPdf(first!);
        yield* texts.progress([
          { itemID: first!.itemID, file: "read" },
          { itemID: last!.itemID, file: "unread" },
        ]);
        yield* steps;
        const early = yield* countIn(ALL);
        expect(early).toEqual({ count: 1, settled: false });
        expect(events).toEqual([]);

        yield* keepPdf(last!);
        yield* texts.progress([
          { itemID: first!.itemID, file: "read" },
          { itemID: last!.itemID, file: "read" },
        ]);
        const read = yield* countIn(ALL);
        expect(read.settled).toBe(false);
        const count = yield* settledCount(ALL);
        expect(count).toBe(2);
        yield* steps;
        expect(events).toEqual(["citations-state-changed"]);

        const scan = { itemID: last!.itemID };
        yield* texts.progress([{ ...scan, file: "unread" }]);
        yield* texts.progress([{ ...scan, file: "read" }]);
        yield* steps;
        expect(events).toEqual([
          "citations-state-changed",
          "citations-state-changed",
        ]);
      }).pipe(Effect.provide(layerLibrary(papers)));
    },
  );
});

const DOI = "10.1234/rivers.2014";
const COPY_TITLE = "Sediment records of an unquiet climate";
const COPY: Citing = {
  ...paper(9, "2014", ["copy"]),
  title: COPY_TITLE,
  creators: [["Ada", "Marsh"]],
};
const COPY_REFERENCE = `Marsh A. ${COPY_TITLE}. 2014.`;

const NO_DOI = "The publisher gave no DOI: see the print.";

const FIELD_IDS = { DOI: 20, extra: 21 } as const;
type Field = readonly [itemID: number, keyof typeof FIELD_IDS, value: string];

/** One field for each item. */
const fieldsSql = (...fields: readonly Field[]) =>
  [
    "insert into fieldsCombined (fieldID, fieldName, custom) values (20, 'DOI', 0), (21, 'extra', 0);",
    ...fields.map(
      ([itemID, field, value]) =>
        `insert into itemDataValues (valueID, value) values (${10_000 + itemID}, '${value}');
        insert into itemData (itemID, fieldID, valueID) values (${itemID}, ${FIELD_IDS[field]}, ${10_000 + itemID});`,
    ),
  ].join("\n");

const readPages = Effect.fnUntraced(function* (
  papers: readonly (readonly [Citing, readonly string[]])[],
) {
  const texts = yield* PdfTexts;
  yield* texts.library;
  const pdfs = papers.flatMap(([each, references]) =>
    each.pdfs.map((pdf) => ({ pdf, references })),
  );
  for (const { pdf, references } of pdfs)
    yield* keepPdf(pdf, ["A page of words.", ...references]);
  yield* texts.progress(
    pdfs.map(({ pdf: { itemID } }) => ({ itemID, file: "read" as const })),
  );
  yield* settledCount(ALL);
});

const placesOf = (cited: string) =>
  Effect.map(listIn(ALL, cited), (list) =>
    list.map(({ place }) => [place.attachmentKey, place.pageIndex]),
  );

describe.skipIf(TOKENIZER === null)("two items of one paper", () => {
  const CITES_FIRST = paper(2, "2020", ["a"]);
  const CITES_COPY = paper(3, "2019", ["b"]);
  const CITES_BOTH = paper(4, "2018", ["c"]);
  const library = [COPY, CITES_FIRST, CITES_COPY, CITES_BOTH];
  const readLibrary = readPages([
    [COPY, []],
    [CITES_FIRST, [REFERENCE]],
    [CITES_COPY, [COPY_REFERENCE]],
    [CITES_BOTH, [COPY_REFERENCE, REFERENCE]],
  ]);

  const OF_THE_PAPER = [
    ["PDFFL222", 1],
    ["PDFFL322", 1],
    ["PDFFL422", 1],
  ];
  const OF_THE_FIRST_ALONE = [
    ["PDFFL222", 1],
    ["PDFFL422", 2],
  ];

  it.effect.each<{ form: string; field: Field }>([
    { form: "in its field", field: [9, "DOI", DOI] },
    {
      form: "as a link in capitals",
      field: [9, "DOI", `https://doi.org/${DOI.toUpperCase()}`],
    },
    { form: "with words around it", field: [9, "DOI", `doi/${DOI} ·`] },
    { form: "in Extra", field: [9, "extra", `Read twice.\nDOI: ${DOI}`] },
    {
      form: "as a link in Extra",
      field: [9, "extra", `DOI: http://dx.doi.org/${DOI}`],
    },
  ])(
    "have one count, and one list with the same places, for a DOI $form",
    ({ field }) =>
      Effect.gen(function* () {
        yield* readLibrary;
        const texts = yield* PdfTexts;
        const { counts } = yield* texts.citingPaperCounts({
          scope: ALL,
          papers: [CITED, keyOf(9)],
        });
        expect([...counts]).toEqual([
          [CITED, 3],
          [keyOf(9), 3],
        ]);
        const ofFirst = yield* placesOf(CITED);
        expect(ofFirst).toEqual(OF_THE_PAPER);
        const ofCopy = yield* placesOf(keyOf(9));
        expect(ofCopy).toEqual(OF_THE_PAPER);
      }).pipe(
        Effect.provide(
          layerLibrary(library, fieldsSql([1, "DOI", DOI], field)),
        ),
      ),
  );

  it.effect(
    "are one paper only while Zotero has one DOI for both, out of the trash, and the counts wait for the next search for citations",
    () => {
      const states = [
        {
          sql: fieldsSql([1, "extra", NO_DOI], [9, "extra", NO_DOI]),
          places: OF_THE_FIRST_ALONE,
        },
        {
          sql: fieldsSql([1, "DOI", "n/a"], [9, "DOI", "n/a"]),
          places: OF_THE_FIRST_ALONE,
        },
        {
          sql: fieldsSql(
            [1, "DOI", DOI],
            [9, "DOI", "10.48550/arxiv.1401.00001"],
          ),
          places: OF_THE_FIRST_ALONE,
        },
        {
          sql: fieldsSql([1, "DOI", DOI], [9, "DOI", DOI]),
          places: OF_THE_PAPER,
        },
        {
          sql: `${fieldsSql([1, "DOI", DOI], [9, "DOI", DOI])}
          insert into deletedItems (itemID) values (9);`,
          places: OF_THE_FIRST_ALONE,
        },
      ];
      return Effect.gen(function* () {
        const { refresh } = yield* Connection;
        yield* readLibrary;
        for (const [at, { places }] of states.entries()) {
          if (at > 0) yield* refresh;
          const now = yield* placesOf(CITED);
          expect(now).toEqual(places);
          const { settled } = yield* countIn(ALL);
          expect(settled).toBe(at === 0);
        }
        yield* Effect.flatMap(PdfTexts, ({ library }) => library);
        const count = yield* settledCount(ALL);
        expect(count).toBe(OF_THE_FIRST_ALONE.length);
      }).pipe(
        Effect.provide(
          layerLibrary(library, (opened) => states[opened - 1]!.sql),
        ),
      );
    },
  );

  it.effect("are one citing paper, also with one out of the scope", () => {
    const mine = paper(2, "2020", ["a"]);
    const inGroup = paper(5, "2020", ["b"]);
    return Effect.gen(function* () {
      yield* readPages([
        [mine, [REFERENCE]],
        [inGroup, [REFERENCE]],
      ]);
      for (const { scope, listed } of [
        { scope: ALL, listed: keyOf(2) },
        { scope: MY_LIBRARY_SCOPE, listed: keyOf(2) },
        {
          scope: {
            mode: "selected" as const,
            libraries: [{ type: "group" as const, groupID: 7 }],
          },
          listed: `${keyOf(5)}g7`,
        },
      ]) {
        const { count } = yield* countIn(scope);
        expect(count).toBe(1);
        const list = yield* listIn(scope);
        expect(list.map(({ indexedKey }) => indexedKey)).toEqual([listed]);
      }
    }).pipe(
      Effect.provide(
        layerLibrary(
          [mine, inGroup],
          FIVE_IN_A_GROUP + fieldsSql([2, "DOI", DOI], [5, "DOI", DOI]),
        ),
      ),
    );
  });

  it.effect("do not cite each other from the time that they are one", () => {
    const papers = [COPY, CITES_FIRST];
    const apart = fieldsSql([1, "DOI", DOI]);
    const together = fieldsSql([1, "DOI", DOI], [9, "DOI", DOI]);
    return Effect.gen(function* () {
      yield* readPages(papers.map((each) => [each, [REFERENCE]]));
      const before = yield* placesOf(CITED);
      expect(before).toEqual([
        ["PDFFL222", 1],
        ["PDFFL922", 1],
      ]);
      yield* Effect.flatMap(Connection, ({ refresh }) => refresh);
      const after = yield* placesOf(CITED);
      expect(after).toEqual([["PDFFL222", 1]]);
    }).pipe(
      Effect.provide(
        layerLibrary(papers, (opened) => (opened === 1 ? apart : together)),
      ),
    );
  });
});

describe.skipIf(TOKENIZER === null)("the citations that a search reads", () => {
  const TITLED: Citing = {
    ...paper(6, "2010", ["six"]),
    title: "Glacier varves as calendars of the past",
    creators: [["Ada", "Marsh"]],
  };
  const TITLED_COPY: Citing = {
    ...paper(7, "2010", ["six"]),
    title: TITLED.title,
    creators: TITLED.creators!,
  };
  const CITES_ALL = paper(2, "2020", ["a"]);
  const CITES_TOO = paper(3, "2021", ["b"]);
  const COPY_WITH_NO_PDF = paper(4, "2020", []);
  const BLANK = paper(8, "2020", ["blank"]);
  const library = [
    COPY,
    CITES_ALL,
    CITES_TOO,
    COPY_WITH_NO_PDF,
    TITLED,
    TITLED_COPY,
    BLANK,
  ];
  const references = [
    REFERENCE,
    COPY_REFERENCE,
    `Marsh A. ${TITLED.title}. 2010.`,
  ];
  const ask = Effect.fnUntraced(function* (
    direction: CitationsRequest["direction"],
    papers: readonly string[],
    libraryIDs: readonly number[] = [1, 2],
  ) {
    const texts = yield* PdfTexts;
    const {
      papers: found,
      unread,
      state,
    } = yield* texts.citations({
      direction,
      papers,
      libraryIDs,
    });
    return {
      found: papers.map((key) =>
        (found.get(key) ?? []).map((items) => items.toSorted()),
      ),
      unread: [...unread],
      state,
    };
  });
  const DOIS = fieldsSql(
    [1, "DOI", DOI],
    [9, "DOI", DOI],
    [2, "DOI", "10.1234/a"],
    [4, "DOI", "10.1234/a"],
  );
  const readLibrary = Effect.gen(function* () {
    yield* readPages([
      [COPY, []],
      [CITES_ALL, references],
      [CITES_TOO, [REFERENCE]],
      [TITLED, []],
      [TITLED_COPY, []],
    ]);
    yield* keepPdf(BLANK.pdfs[0]!, []);
    yield* settledCount(ALL);
  });

  it.effect(
    "gives each paper once, with all its items, in both directions",
    () =>
      Effect.gen(function* () {
        yield* readLibrary;
        const citing = yield* ask("citing", [CITED, keyOf(9), keyOf(6)]);
        const theCopies = [keyOf(2), keyOf(4)];
        expect(citing).toEqual({
          found: [
            [theCopies, [keyOf(3)]],
            [theCopies, [keyOf(3)]],
            [theCopies],
          ],
          unread: [],
          state: { _tag: "Ready", updating: false },
        });
        const cited = yield* ask("cited", [keyOf(2), keyOf(4), keyOf(3)]);
        const theRivers = [keyOf(9), CITED].toSorted();
        expect(cited.found).toEqual([
          [theRivers, [keyOf(6), keyOf(7)]],
          [theRivers, [keyOf(6), keyOf(7)]],
          [theRivers],
        ]);
      }).pipe(Effect.provide(layerLibrary(library, DOIS))),
  );

  it.effect("says why a paper gives no paper that it cites", () =>
    Effect.gen(function* () {
      yield* readLibrary;
      const cited = yield* ask("cited", [CITED, keyOf(5), keyOf(8), keyOf(3)]);
      expect(cited.unread).toEqual([
        [CITED, "no-pdf"],
        [keyOf(8), "no-text"],
      ]);
      const citing = yield* ask("citing", [CITED, keyOf(8)]);
      expect(citing.unread).toEqual([]);
    }).pipe(Effect.provide(layerLibrary(library))),
  );

  it.effect("reads and gives only the papers of the libraries", () => {
    const mine = paper(2, "2020", ["a"]);
    const inGroup = paper(5, "2018", ["e"]);
    return Effect.gen(function* () {
      yield* readAll([mine, inGroup]);
      yield* settledCount(ALL);
      const everywhere = yield* ask("citing", [CITED]);
      expect(everywhere.found).toEqual([[[keyOf(2)], [`${keyOf(5)}g7`]]]);
      const own = yield* ask("citing", [CITED], [1]);
      expect(own.found).toEqual([[[keyOf(2)]]]);
      const fromGroup = yield* ask("cited", [`${keyOf(5)}g7`]);
      expect(fromGroup.found).toEqual([[[CITED]]]);
      const outside = yield* ask("cited", [`${keyOf(5)}g7`], [2]);
      expect(outside.found).toEqual([[]]);
    }).pipe(Effect.provide(layerLibrary([mine, inGroup], FIVE_IN_A_GROUP)));
  });

  it.effect(
    "says that ZotLit has no text of the PDFs, or that it still reads them",
    () =>
      Effect.gen(function* () {
        const before = yield* ask("citing", [CITED]);
        expect(before.state).toEqual(NO_PDF_TEXT);
        const texts = yield* PdfTexts;
        yield* texts.library;
        const reading = yield* ask("citing", [CITED]);
        expect(reading.state).toEqual({ _tag: "Ready", updating: true });
      }).pipe(Effect.provide(layerLibrary([CITES_ALL]))),
  );

  it.effect(
    "tells of the start of the reading to those that have an answer from before it, and of one more PDF only at its end",
    () => {
      const [first, second] = [CITES_ALL, CITES_TOO].flatMap(
        ({ pdfs }) => pdfs,
      );
      const CHANGED = "citations-state-changed";
      return Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const events = yield* followEvents;
        yield* texts.stored;
        const before = yield* ask("citing", [CITED]);
        expect(before.state).toEqual(NO_PDF_TEXT);

        yield* texts.library;
        yield* steps;
        expect(events).toEqual([CHANGED]);
        const reading = yield* ask("citing", [CITED]);
        expect(reading.state).toEqual({ _tag: "Ready", updating: true });

        yield* keepPdf(first!);
        yield* texts.progress([{ itemID: first!.itemID, file: "read" }]);
        yield* settledCount(ALL);
        yield* steps;
        expect(events).toEqual([CHANGED, CHANGED]);
        const read = yield* ask("citing", [CITED]);
        expect(read.state).toEqual({ _tag: "Ready", updating: false });

        yield* texts.library;
        yield* texts.progress([{ itemID: second!.itemID, file: "unread" }]);
        yield* ask("citing", [CITED]);
        yield* keepPdf(second!);
        yield* texts.progress([{ itemID: second!.itemID, file: "read" }]);
        yield* settledCount(ALL);
        yield* steps;
        expect(events).toEqual([CHANGED, CHANGED, CHANGED]);
      }).pipe(Effect.provide(layerLibrary([CITES_ALL, CITES_TOO])));
    },
  );

  it.effect(
    "reads the texts while the reading of PDFs is off, until a person deletes them",
    () =>
      Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* readAll([CITES_ALL]);
        yield* texts.stopReading;
        yield* settledCount(ALL);
        const off = yield* ask("citing", [CITED]);
        expect(off.found).toEqual([[[keyOf(2)]]]);
        yield* texts.deleteAll;
        const deleted = yield* ask("citing", [CITED]);
        expect(deleted.state).toEqual(NO_PDF_TEXT);
      }).pipe(Effect.provide(layerLibrary([CITES_ALL]))),
  );
});

describe.skipIf(TOKENIZER === null)("a citing PDF whose file changed", () => {
  const papers = [paper(2, "2020", ["a"]), paper(3, "2019", ["b"])];
  const [replaced] = papers.flatMap(({ pdfs }) => pdfs);
  const readThenReplace = Effect.fnUntraced(function* (path: string) {
    const texts = yield* PdfTexts;
    yield* readAll(papers);
    yield* keepPdf(replaced!, undefined, stampOf(statSync(path)));
    const before = yield* settledCount(ALL);
    expect(before).toBe(2);
    writeFileSync(path, "another paper");
    return texts;
  });
  const onDisk = () => {
    const dataDir = mkdtempSync(join(root, "zotero-"));
    const path = join(dataDir, "storage", replaced!.key, "a.pdf");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "a");
    return { path, layer: layerLibrary(papers, "", dataDir) };
  };
  const answers = Effect.gen(function* () {
    const { count } = yield* countIn(ALL);
    const list = yield* listIn(ALL);
    return { count, list: list.map(({ indexedKey }) => indexedKey) };
  });

  it.effect(
    "is in no count and no list of citing papers, with the reading on or off",
    () => {
      const { path, layer } = onDisk();
      return Effect.gen(function* () {
        const { stopReading } = yield* readThenReplace(path);
        const on = yield* answers;
        expect(on).toEqual({ count: 1, list: [keyOf(3)] });
        yield* stopReading;
        const off = yield* answers;
        expect(off).toEqual({ count: 1, list: [keyOf(3)] });
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("gives no paper that the earlier file cites", () => {
    const { path, layer } = onDisk();
    return Effect.gen(function* () {
      const texts = yield* readThenReplace(path);
      const { papers: cited, unread } = yield* texts.citations({
        direction: "cited",
        papers: papers.map(({ key }) => key),
        libraryIDs: [1],
      });
      expect([...cited]).toEqual([
        [keyOf(2), []],
        [keyOf(3), [[CITED]]],
      ]);
      expect([...unread]).toEqual([[keyOf(2), "no-text"]]);
    }).pipe(Effect.provide(layer));
  });
});

describe.skipIf(TOKENIZER === null)("the PDFs that ZotLit did not read", () => {
  const READ = paper(2, "2020", ["a"]);
  const SCAN = paper(3, "2021", ["b"]);
  const IN_STORAGE = paper(4, "2019", ["c"]);
  const LINKED = paper(6, "2010", ["d"]);
  const IN_THE_CLOUD = paper(7, "2011", ["e"]);
  const OF_THE_GROUP = paper(5, "2018", ["f"]);
  const LINK =
    "update itemAttachments set linkMode = 2, path = 'attachments:b.pdf' where itemID = 60;";

  const dataDirWith = (...files: readonly string[]) => {
    const dataDir = mkdtempSync(join(root, "zotero-"));
    for (const file of files) {
      const path = join(dataDir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
    }
    return dataDir;
  };
  const inStorage = ({ pdfs }: Citing) => `storage/${pdfs[0]!.key}/a.pdf`;

  const unread = Effect.fnUntraced(function* (libraryIDs: readonly number[]) {
    const texts = yield* PdfTexts;
    const { state } = yield* texts.citations({
      direction: "citing",
      papers: [CITED],
      libraryIDs,
    });
    const { unreadPdfs } = yield* texts.citingPaperCounts({
      scope: libraryIDs.length === 1 ? MY_LIBRARY_SCOPE : ALL,
      papers: [CITED],
    });
    return { list: state, card: unreadPdfs };
  });
  const readBoth = Effect.gen(function* () {
    const texts = yield* PdfTexts;
    yield* texts.library;
    yield* keepPdf(READ.pdfs[0]!);
    const { itemID, key, md5 } = SCAN.pdfs[0]!;
    yield* texts.keep(
      { itemID, key, libraryID: 1, size: 1, modifiedMs: 1, md5 },
      { parts: [], pageCount: 1, textPages: 0 },
    );
    yield* texts.progress([]);
    yield* settledCount(ALL);
  });
  const turnOff = Effect.gen(function* () {
    yield* Effect.flatMap(PdfTexts, ({ stopReading }) => stopReading);
    yield* settledCount(ALL);
  });
  const ready = { _tag: "Ready", updating: false };

  it.effect(
    "are counted while the reading is off, when their file is on this computer and in a library of the search",
    () => {
      const papers = [
        READ,
        SCAN,
        IN_STORAGE,
        LINKED,
        IN_THE_CLOUD,
        OF_THE_GROUP,
      ];
      const files = [READ, SCAN, IN_STORAGE, OF_THE_GROUP].map(inStorage);
      return Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const events = yield* followEvents;
        yield* readBoth;
        const on = yield* unread([1, 2]);
        expect(on).toEqual({ list: ready, card: 0 });

        yield* turnOff;
        const everywhere = yield* unread([1, 2]);
        expect(everywhere).toEqual({
          list: { ...ready, unreadPdfs: 3 },
          card: 3,
        });
        const mine = yield* unread([1]);
        expect(mine).toEqual({ list: { ...ready, unreadPdfs: 2 }, card: 2 });
        const cited = yield* texts.citations({
          direction: "cited",
          papers: [keyOf(2)],
          libraryIDs: [1, 2],
        });
        expect(cited.state).toEqual(ready);

        yield* steps;
        events.length = 0;
        yield* texts.library;
        yield* steps;
        expect(events).toEqual(["citations-state-changed"]);
        const again = yield* unread([1, 2]);
        expect(again).toEqual({
          list: { _tag: "Ready", updating: true },
          card: 0,
        });
      }).pipe(
        Effect.provide(
          layerLibrary(
            papers,
            FIVE_IN_A_GROUP + LINK,
            dataDirWith(...files, "linked/b.pdf"),
          ),
        ),
      );
    },
  );

  it.effect(
    "are none when each PDF was read before the reading went off",
    () => {
      const papers = [READ, SCAN];
      return Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const events = yield* followEvents;
        yield* readBoth;
        yield* turnOff;
        const off = yield* unread([1]);
        expect(off).toEqual({ list: ready, card: 0 });

        yield* steps;
        events.length = 0;
        yield* texts.library;
        yield* steps;
        expect(events).toEqual([]);
      }).pipe(
        Effect.provide(
          layerLibrary(papers, "", dataDirWith(...papers.map(inStorage))),
        ),
      );
    },
  );
});

describe.skipIf(TOKENIZER === null)("the place of a citation", () => {
  const SENTENCE = "Rivers keep slow records of the rain (Marsh, 2014).";
  const BODY = `Lakes forget. ${SENTENCE} Floods leave few of them (Marsh, 2014; Lind, 2009).`;
  const placesFor = Effect.fnUntraced(function* (
    pairs: readonly CitationPair[],
    scope: LibraryScope = ALL,
  ) {
    const texts = yield* PdfTexts;
    return yield* texts.citationPlaces({ scope, pairs });
  });
  const keep = Effect.fnUntraced(function* (
    pdfs: readonly (readonly [Pdf, readonly PageLines[]])[],
  ) {
    const texts = yield* PdfTexts;
    yield* texts.library;
    for (const [pdf, pages] of pdfs) yield* keepPdf(pdf, pages);
    yield* texts.progress([]);
    yield* settledCount(ALL);
  });

  it.effect(
    "is the sentence that says most, with its marker and how many times the text cites the paper",
    () => {
      const papers = [paper(2, "2020", ["a"])];
      return Effect.gen(function* () {
        yield* keep([
          [papers[0]!.pdfs[0]!, ["A page of words.", BODY, REFERENCE]],
        ]);
        const [place] = yield* placesFor([
          { citing: [keyOf(2)], cited: [CITED] },
        ]);
        const { text } = place!;
        expect(place).toMatchObject({
          _tag: "Mention",
          attachmentKey: "PDFFL222",
          pageIndex: 1,
          text: { text: SENTENCE },
          count: 2,
        });
        expect(text.ranges.map((range) => text.text.slice(...range))).toEqual([
          "Marsh, 2014",
        ]);
        const list = yield* listIn(ALL);
        expect(list.map((citing) => citing.place)).toEqual([place]);
      }).pipe(Effect.provide(layerLibrary(papers)));
    },
  );

  it.effect(
    "links to the part of a sentence over a page end that is on the page of the marker",
    () => {
      const papers = [paper(2, "2020", ["a"]), paper(3, "2019", ["b"])];
      const [next, before] = papers.map(({ pdfs }) => pdfs[0]!);
      return Effect.gen(function* () {
        yield* keep([
          [
            next!,
            [
              "Lakes forget. In dry years the rivers keep slow re\u{ad}",
              "cords of the rain (Marsh, 2014). Floods leave few.",
              REFERENCE,
            ],
          ],
          [
            before!,
            [
              "Lakes forget. The rain of Marsh (2014) leaves slow",
              "records in rivers. Floods leave few.",
              REFERENCE,
            ],
          ],
        ]);
        const places = yield* placesFor(
          [2, 3].map((itemID) => ({ citing: [keyOf(itemID)], cited: [CITED] })),
        );
        expect(
          places.map(
            (place) =>
              place && [place.pageIndex, place.text.text, place.anchor.exact],
          ),
        ).toEqual([
          [
            1,
            "In dry years the rivers keep slow records of the rain (Marsh, 2014).",
            "cords of the rain (Marsh, 2014).",
          ],
          [
            0,
            "The rain of Marsh (2014) leaves slow records in rivers.",
            "The rain of Marsh (2014) leaves slow",
          ],
        ]);
      }).pipe(Effect.provide(layerLibrary(papers)));
    },
  );

  it.effect(
    "links to a sentence with the running heads of the whole page around it",
    () => {
      const papers = [paper(2, "2020", ["a"])];
      return Effect.gen(function* () {
        yield* keep([
          [
            papers[0]!.pdfs[0]!,
            [SENTENCE, "Lakes forget.", REFERENCE].map((text, at) => [
              "River Studies",
              text,
              `${at + 1}`,
            ]),
          ],
        ]);
        const [place] = yield* placesFor([
          { citing: [keyOf(2)], cited: [CITED] },
        ]);
        expect(place!.anchor).toMatchObject({
          exact: SENTENCE,
          prefix: "River Studies ",
          suffix: " 1",
          hint: { pageIndex: 0, at: 12 / 56 },
        });
      }).pipe(Effect.provide(layerLibrary(papers)));
    },
  );

  it.effect(
    "links to a long sentence with the context of its page, not with the marks of the cut",
    () => {
      const papers = [paper(2, "2020", ["a"])];
      const page = `Lakes forget. ${"Rivers and ".repeat(60)}lakes (Marsh, 2014) ${"and more ".repeat(60)}end.`;
      return Effect.gen(function* () {
        yield* keep([[papers[0]!.pdfs[0]!, [page, REFERENCE]]]);
        const [place] = yield* placesFor([
          { citing: [keyOf(2)], cited: [CITED] },
        ]);
        const { text, anchor } = place!;
        expect(text.text).toMatch(/^….*…$/u);
        expect(anchor.exact).toBe(text.text.slice(1, -1));
        const { prefix, exact, suffix, hint } = anchor;
        expect(prefix).not.toBe("");
        expect(suffix).not.toBe("");
        expect(page).toContain(prefix + exact + suffix);
        expect(hint).toMatchObject({
          pageIndex: 0,
          md5: papers[0]!.pdfs[0]!.md5,
        });
      }).pipe(Effect.provide(layerLibrary(papers)));
    },
  );

  it.effect(
    "is in the PDF of the paper that has the sentence, also when it is of another item of the paper",
    () => {
      const shown = paper(2, "2020", ["a", "b"]);
      const copy = paper(3, "2020", ["c"]);
      const papers = [shown, copy];
      const pages = [BODY, REFERENCE];
      return Effect.gen(function* () {
        const pair = [{ citing: [keyOf(2)], cited: [CITED] }];
        const [first, second] = shown.pdfs;
        yield* keep([
          [first!, ["A page of words.", REFERENCE]],
          [copy.pdfs[0]!, pages],
        ]);
        const inCopy = yield* placesFor(pair);
        expect(inCopy).toMatchObject([
          { _tag: "Mention", attachmentKey: "PDFFL322" },
        ]);
        yield* keep([[second!, ["Another edition.", ...pages]]]);
        const inOwn = yield* placesFor(pair);
        expect(inOwn).toMatchObject([
          { _tag: "Mention", attachmentKey: "PDFFL223", pageIndex: 1 },
        ]);
      }).pipe(
        Effect.provide(
          layerLibrary(
            papers,
            fieldsSql([2, "DOI", "10.1234/a"], [3, "DOI", "10.1234/a"]),
          ),
        ),
      );
    },
  );

  it.effect(
    "has the key of a PDF of a group, and is none out of the scope or for a paper that does not cite the other",
    () => {
      const papers = [paper(5, "2018", ["e"]), paper(6, "2010", ["f"])];
      return Effect.gen(function* () {
        yield* keep([
          [papers[0]!.pdfs[0]!, [BODY, REFERENCE]],
          [papers[1]!.pdfs[0]!, ["A page of words."]],
        ]);
        const pairs = [5, 6].map((itemID) => ({
          citing: [keyOf(itemID) + (itemID === 5 ? "g7" : "")],
          cited: [CITED],
        }));
        const everywhere = yield* placesFor(pairs);
        expect(everywhere).toMatchObject([
          { attachmentKey: "PDFFL522g7" },
          null,
        ]);
        const mine = yield* placesFor(pairs, MY_LIBRARY_SCOPE);
        expect(mine).toEqual([null, null]);
      }).pipe(Effect.provide(layerLibrary(papers, FIVE_IN_A_GROUP)));
    },
  );
});
