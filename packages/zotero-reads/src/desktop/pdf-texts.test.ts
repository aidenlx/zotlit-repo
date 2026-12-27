import type { PdfTextFile } from "#contract/rpc.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Stream,
} from "effect";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { inflateRawSync } from "node:zlib";
import { afterAll, onTestFinished, vi } from "vitest";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import { getItemIDsByKey } from "@zotlit/db";
import { printedPage, printedRecord } from "@zotlit/db/__fixtures__/pdf-page";
import { connectClient } from "@zotlit/db/client/node";
import type { ReadPage } from "@zotlit/db/pdf-record";
import { encodeRecord } from "@zotlit/db/pdf-record";
import type { PdfCounts, PdfFileState } from "@zotlit/db/pdf-text";
import {
  deletePdfTexts,
  keepPdfText,
  matchingPages,
  MOST_PAGES_WITH_PARTS,
  openPdfTextStore,
  pdfCounter,
  settleTexts,
  syncAttachments,
} from "@zotlit/db/pdf-text";
import { UNIT_WINDOW } from "@zotlit/db/search/limits";
import { rowMatch } from "@zotlit/item-query/search-matches";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import type { LogicalPage } from "@zotlit/shared/document-view";

import { stampOf } from "./file-stamp.ts";
import { layerPdfTexts } from "./pdf-texts.ts";
import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { damageFile } from "#__fixtures__/damage-file.ts";
import { endsRows, unpairedRows } from "#__fixtures__/ends-rows.ts";
import { findRequest } from "#__fixtures__/find-jobs.ts";
import {
  fileConfig,
  memoryOpener,
  seedWorksSql,
} from "#__fixtures__/in-process.ts";
import { Connection, layerRcRef, read } from "#worker/connection.ts";
import { PdfTexts } from "#worker/pdf-texts.ts";

const statHold = vi.hoisted(() => ({
  until: null as ((path: string) => Promise<void>) | null,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async stat(...args: Parameters<typeof actual.stat>) {
      await statHold.until?.(String(args[0]));
      return actual.stat(...args);
    },
  };
});

const LIBRARY = hostLibrary();
setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;
const root = mkdtempSync(join(tmpdir(), "zotlit-pdf-texts-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const seedOf = (river: string, lake: string) => `${seedWorksSql(
  [
    { itemID: 1, key: "PAPER001", title: "Rivers" },
    { itemID: 2, key: "PAPER002", title: "Lakes" },
  ],
  [
    {
      itemID: 11,
      key: river,
      parentItemID: 1,
      path: "storage:a.pdf",
      linkMode: 0,
    },
    {
      itemID: 12,
      key: lake,
      parentItemID: 2,
      path: "storage:b.pdf",
      linkMode: 0,
    },
  ],
)}
  update itemAttachments set contentType = 'application/pdf';
  insert into fieldsCombined (fieldID, fieldName, custom) values (13, 'pages', 0);
  insert into itemDataValues (valueID, value) values (900, '40-42');
  insert into itemData (itemID, fieldID, valueID) values (1, 13, 900);`;

const SEED = seedOf("PDF00001", "PDF00002");
/** A request by key takes only a key that Zotero can make. */
const KEYED = seedOf("RVERSPDF", "LAKESPDF");

const pdf = (itemID: number, key: string, md5: string): PdfTextFile => ({
  itemID,
  key,
  libraryID: 1,
  size: 10,
  modifiedMs: 5,
  md5,
});

const RIVERS = {
  parts: encodeRecord(
    printedRecord([
      ["A river runs to the deep"],
      ["sea with cold water."],
      ["A line of other words. ".repeat(5), "The delta is flat."],
    ]),
  ),
  pageCount: 3,
  textPages: 3,
};

const NUMBERED = {
  ...RIVERS,
  parts: encodeRecord(
    printedRecord([
      ["102", "A glacier melts."],
      ["103", "The moraine stays."],
      ["104", "The valley is wide."],
    ]),
  ),
};

const NOTE = "1 Marsh drew the map.";

const PARAGRAPH_START = "¶";
const isNote = (text: string) => /^\d /u.test(text);

function recordWithNotes(pages: readonly (readonly string[])[]) {
  const { pages: printed, ...facts } = printedRecord(
    pages.map((lines) =>
      lines.map((line) => line.replace(PARAGRAPH_START, "")),
    ),
  );
  return {
    parts: encodeRecord({
      ...facts,
      pages: (printed as ReadPage[]).map((page, pageAt) => ({
        ...page,
        lines: page.lines.map((line, at) => ({
          ...line,
          fontSize: isNote(line.text) ? 7 : line.fontSize,
          endsParagraph:
            pages[pageAt]![at + 1]?.startsWith(PARAGRAPH_START) ?? false,
        })),
      })),
    }),
    pageCount: pages.length,
    textPages: pages.length,
  };
}

const withMarks = ({ blocks, continuesEarlierBlock }: LogicalPage) => [
  ...(continuesEarlierBlock ? ["(in an earlier block)"] : []),
  ...blocks.map(({ text, continuesEarlierPage }) =>
    continuesEarlierPage ? `(rest) ${text}` : text,
  ),
];

const blockTexts = (pages: readonly LogicalPage[]) =>
  pages.flatMap(({ blocks }) => blocks.map(({ text }) => text));

const NO_PDFS: PdfCounts = {
  searchable: 0,
  unindexed: 0,
  unread: 0,
  noText: 0,
  fileMissing: 0,
};

const CITING = {
  parts: encodeRecord(
    printedRecord([
      ["Lakes are deep."],
      ["Marsh A. Rivers as slow archives of a changing climate. 2014."],
    ]),
  ),
  pageCount: 2,
  textPages: 2,
};
const CITED_SEED = SEED.replace(
  "Rivers",
  "Rivers as slow archives of a changing climate",
);

/** The citations come after `keep` gives its answer. */
const citationsAfterSteps = Effect.fnUntraced(function* (store: string) {
  using sqlite = new DatabaseSync(join(root, `${store}.sqlite`));
  const read = sqlite.prepare(
    "select itemID, citedItemID, via from pdfCitation",
  );
  for (let step = 0; step < 1000 && read.all().length === 0; step++)
    yield* Effect.yieldNow;
  return read.all().map((row) => ({ ...row }));
});

const pagesFor = Effect.fnUntraced(function* (words: string) {
  const texts = yield* PdfTexts;
  const request = findRequest(words, { kinds: ["page"] });
  const { hits } = yield* texts.find(request);
  const marks = yield* texts.marks({ terms: request.terms, units: hits });
  return hits.map(({ key, parentItemID, pageIndex }, at) => ({
    key,
    parentItemID,
    pageIndex,
    pageLabel: marks[at]!.pageLabel,
    marked: marks[at]!.fields.flatMap(({ text, ranges }) =>
      ranges.map(([start, end]) => text.slice(start, end)),
    ),
  }));
});

const openedStore = (path: string) => {
  const sqlite = new DatabaseSync(path, { allowExtension: true });
  loadSearchTokenizer(sqlite, LIBRARY!);
  const db = connectClient(sqlite);
  openPdfTextStore(db, 1);
  return { db, [Symbol.dispose]: () => sqlite.close() };
};

const memoryStore = () => openedStore(":memory:");

const plainParts = (parts: readonly string[]) =>
  parts.map((part) => Buffer.from(part));
const asPlain = (part: Uint8Array) => Buffer.from(part).toString();
const TOKENIZER_1 = { tokenizer: 1, inflate: asPlain };

let stores = 0;

const layerWindow = (
  seed: string,
  store = String(++stores),
  databasePath = "/zotero.sqlite",
) =>
  layerPdfTexts({
    ...fileConfig(databasePath, null),
    searchIndex: {
      library: LIBRARY!,
      version: 1,
      path: join(root, `${store}-items.sqlite`),
      pdfTextPath: join(root, `${store}.sqlite`),
    },
  }).pipe(Layer.provideMerge(layerRcRef(memoryOpener(() => seed).open)));

function libraryOnDisk() {
  const dataDir = join(root, `${++stores}-zotero`);
  const path = join(dataDir, "storage", "RVERSPDF", "a.pdf");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "rivers");
  const readPdf = Effect.gen(function* () {
    const texts = yield* PdfTexts;
    yield* texts.library;
    yield* texts.keep(
      { ...pdf(11, "RVERSPDF", "rivers"), ...stampOf(statSync(path)) },
      {
        ...RIVERS,
        parts: encodeRecord({
          ...printedRecord([["The delta is flat."]]),
          outline: [{ title: "Delta", parent: null, target: null }],
        }),
      },
    );
    yield* texts.progress([{ itemID: 11, file: "read" }]);
  });
  return {
    path,
    readPdf,
    layer: layerWindow(KEYED, undefined, join(dataDir, "zotero.sqlite")),
  };
}

const followEvents = Effect.gen(function* () {
  const texts = yield* PdfTexts;
  const events: string[] = [];
  yield* texts.changes!.pipe(
    Stream.runForEach(({ _tag }) => Effect.sync(() => events.push(_tag))),
    Effect.forkScoped({ startImmediately: true }),
  );
  return events;
});

describe.skipIf(LIBRARY === null)("the text of the PDFs", () => {
  it.effect(
    "finds the pages with the words, on the page where the match starts, with its label",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "rivers"), RIVERS);

        const page = { key: "PDF00001", parentItemID: 1 };
        const delta = yield* pagesFor("delta");
        expect(delta).toEqual([
          { ...page, pageIndex: 2, pageLabel: "42", marked: ["delta"] },
        ]);
        const overPageEnd = yield* pagesFor('"deep sea"');
        expect(overPageEnd).toEqual([
          { ...page, pageIndex: 0, pageLabel: "40", marked: ["deep\nsea"] },
        ]);
        for (const [words, marked] of [
          ["cold", ["cold"]],
          ['"sea with"', ["sea with"]],
        ] as const) {
          const atPageStart = yield* pagesFor(words);
          expect(atPageStart).toEqual([
            { ...page, pageIndex: 1, pageLabel: "41", marked },
          ]);
        }
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "leaves out the lines that the page does not show",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const page = printedPage([
          "The river",
          "A draft of the methods",
          "runs north.",
        ]);
        const lines = page.lines.map((line, at) => ({
          ...line,
          clipped: at === 1,
        }));
        yield* texts.keep(pdf(11, "PDF00001", "clipped"), {
          parts: encodeRecord({
            ...printedRecord([]),
            pages: [{ ...page, lines }],
          }),
          pageCount: 1,
          textPages: 1,
        });

        const hidden = yield* pagesFor("methods");
        expect(hidden).toEqual([]);
        const shown = yield* pagesFor('"river runs north"');
        expect(shown).toMatchObject([
          { pageIndex: 0, marked: ["river runs north"] },
        ]);
        const read = yield* texts.pages({
          itemID: 11,
          first: 0,
          end: 1,
          maxCharacters: 1000,
          withRunIn: true,
        });
        expect(blockTexts(read)).toEqual(["The river\nruns north."]);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  const SURVEY = 0;
  const DELTA = 2;
  const CJK = 3;
  const DIVIDED = '"in-dicated by the open panel"';
  it.effect.each<
    readonly [
      what: string,
      search: string,
      found: readonly (readonly [page: number, marked: readonly string[]])[],
    ]
  >([
    [
      "a hyphen that the page dropped",
      DIVIDED,
      [[SURVEY, ["indicated by the open panel"]]],
    ],
    [
      "a word that the page divides",
      '"deltas store carbon in layers of wet mud"',
      [[DELTA, ["deltas store car bon in layers of wet mud"]]],
    ],
    [
      "a space that the phrase lost",
      '"the survey resultsindicated by the open panel."',
      [[SURVEY, ["The survey results indicated by the open panel"]]],
    ],
    [
      "a last word that the person still types",
      '"the survey results indicated by the op"',
      [[SURVEY, ["The survey results indicated by the op"]]],
    ],
    [
      "a Latin word in a Chinese phrase",
      '"长江流域的 Car-bon 观测"',
      [[CJK, ["长江流域的 Carbon 观测"]]],
    ],
    [
      "another word on the page",
      `${DIVIDED} stable`,
      [[SURVEY, ["indicated by the open panel", "stable"]]],
    ],
    ["another word that is not on the page", `${DIVIDED} mud`, []],
    ["an excluded word on the page", `${DIVIDED} -stable`, []],
    ["an excluded phrase on the page", `${DIVIDED} -"three years"`, []],
    [
      "an excluded phrase on another page",
      `${DIVIDED} -"wet mud"`,
      [[SURVEY, ["indicated by the open panel"]]],
    ],
    [
      "OR with a phrase that a page has",
      `${DIVIDED} OR "wet mud"`,
      [
        [DELTA, ["wet mud"]],
        [SURVEY, ["indicated by the open panel"]],
      ],
    ],
    [
      "OR with a word of the same page",
      `${DIVIDED} OR stable`,
      [[SURVEY, ["indicated by the open panel", "stable"]]],
    ],
    ["other digits", '"rates of 35 and 7 in the group"', []],
    ["another word in its place", '"indicated by the wide open panel"', []],
    ["another Japanese character in its place", '"物質の濃度は測定した"', []],
    ["another Chinese character in its place", '"长江流域的水文观察"', []],
    ["another Korean syllable in its place", '"강의 유량을 측정했다"', []],
  ])(
    "finds a quoted phrase whose words the page divides in another way: %s",
    Effect.fnUntraced(
      function* ([, search, expected]) {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "phrases"), {
          parts: encodeRecord(
            printedRecord([
              [
                "The survey results indicated by the open panel are stable over three years.",
              ],
              ["We saw rates of 3 5 and 7 in the group."],
              ["River deltas store car bon in layers of wet mud."],
              [
                "放射性物質の濃度を測定した。长江流域的水文观测。강의 유량을 측정한다. 长江流域的 Carbon 观测。",
              ],
            ]),
          ),
          pageCount: 4,
          textPages: 4,
        });

        const found = yield* pagesFor(search);
        expect(
          found.map(({ pageIndex, marked }) => [pageIndex, marked]),
        ).toEqual(expected);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  const WITH_PHRASE =
    "The survey results indicated by the open panel are stable.";
  const withParts = (count: number) =>
    Array.from(
      { length: count },
      (_, page) =>
        `Site ${"a".repeat(page + 1)} is indicated by the open door and seen by the open panel.`,
    );
  it.effect.each<
    readonly [
      what: string,
      pages: readonly string[],
      expected: { readonly found: number; readonly cut: boolean },
    ]
  >([
    [
      "when the phrase is on the last page that it checks",
      [...withParts(7), WITH_PHRASE],
      { found: 1, cut: false },
    ],
    [
      "when it checks each page and none has the phrase",
      withParts(8),
      { found: 0, cut: false },
    ],
    [
      "when the phrase is on a page that it does not check",
      [...withParts(8), WITH_PHRASE],
      { found: 0, cut: true },
    ],
  ])(
    "says cut only while a page that can have the quoted phrase is not checked: %s",
    Effect.fnUntraced(
      function* ([what, pages, { found, cut }]) {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", what), {
          parts: encodeRecord(printedRecord(pages.map((text) => [text]))),
          pageCount: pages.length,
          textPages: pages.length,
        });

        const { hits, indexes } = yield* texts.find(
          findRequest(DIVIDED, { kinds: ["page"] }),
        );
        expect(hits).toHaveLength(found);
        expect(indexes).toMatchObject([{ index: "pages", cut }]);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "says cut when the pages it read are all of papers that a condition leaves out",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const count = MOST_PAGES_WITH_PARTS;
        yield* texts.keep(pdf(11, "PDF00001", "left-out"), {
          parts: encodeRecord(
            printedRecord(withParts(count).map((text) => [text])),
          ),
          pageCount: count,
          textPages: count,
        });
        yield* texts.keep(pdf(12, "PDF00002", "phrase"), {
          parts: encodeRecord(printedRecord([[WITH_PHRASE]])),
          pageCount: 1,
          textPages: 1,
        });

        const { hits, indexes } = yield* texts.find({
          ...findRequest(DIVIDED, { kinds: ["page"] }),
          hit: { colors: null, notColors: [], tags: [], notTags: ["read"] },
        });
        expect(hits).toEqual([]);
        expect(indexes).toMatchObject([{ index: "pages", cut: true }]);
      },
      Effect.provide(
        layerWindow(
          `${SEED}
          insert into tags (tagID, name) values (1, 'read');
          insert into itemTags (itemID, tagID, type) values (1, 1, 0);`,
        ),
      ),
    ),
  );

  it.effect(
    "finds and marks Traditional Chinese for a Simplified query, and the reverse",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "chinese"), {
          parts: encodeRecord(
            printedRecord([["臺灣河流的觀測數據。"], ["大陆河流的观测数据。"]]),
          ),
          pageCount: 2,
          textPages: 2,
        });

        for (const words of ["观测数据", "觀測數據"]) {
          const found = yield* pagesFor(words);
          expect(new Set(found.map(({ pageIndex }) => pageIndex))).toEqual(
            new Set([0, 1]),
          );
          expect(new Set(found.flatMap(({ marked }) => marked))).toEqual(
            new Set(["觀測數據", "观测数据"]),
          );
        }
        const taiwan = yield* pagesFor("台湾");
        expect(taiwan).toMatchObject([{ pageIndex: 0, marked: ["臺灣"] }]);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "keeps which paper a PDF cites, and forgets it with the text",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(12, "PDF00002", "lakes"), CITING);
        const cited = yield* citationsAfterSteps(store);
        expect(cited).toEqual([{ itemID: 12, citedItemID: 1, via: "title" }]);

        yield* texts.deleteAll;
        using sqlite = new DatabaseSync(join(root, `${store}.sqlite`));
        const left = sqlite.prepare("select * from pdfCitation").all();
        expect(left).toEqual([]);
      }).pipe(Effect.provide(layerWindow(CITED_SEED, store)));
    }),
  );

  it.effect(
    "reads and finds a PDF also when the citations cannot be kept",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        using sqlite = new DatabaseSync(join(root, `${store}.sqlite`));
        sqlite.exec("drop table pdfCitableItem");
        yield* texts.keep(pdf(12, "PDF00002", "lakes"), CITING);
        yield* citationsAfterSteps(store);
        yield* texts.keep(pdf(11, "PDF00001", "rivers"), RIVERS);
        const found = yield* pagesFor("delta");
        expect(found).toMatchObject([{ key: "PDF00001" }]);
      }).pipe(Effect.provide(layerWindow(CITED_SEED, store)));
    }),
  );

  it.effect(
    "shows the number that a page prints, not the one of the pages field",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "numbered"), NUMBERED);

        const [found] = yield* pagesFor("moraine");
        expect(found).toMatchObject({ pageIndex: 1, pageLabel: "103" });
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "gives the text of a range of pages over two parts of the record, and the label of each page",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const lines = Array.from(
          { length: 40 },
          (_, at) => `Pa${"a".repeat(at)}ge.`,
        );
        const pages = lines.map((line, at) => [line, `${at + 101}`]);
        yield* texts.keep(pdf(11, "PDF00001", "book"), {
          parts: encodeRecord(printedRecord(pages)),
          pageCount: 40,
          textPages: 40,
        });

        const facts = yield* texts.facts(11);
        expect(facts).toEqual({
          _tag: "Read",
          pageCount: 40,
          textPages: 40,
          pageLabels: lines.map((_, at) => `${at + 101}`),
        });
        const range = {
          itemID: 11,
          first: 30,
          end: 35,
          maxCharacters: 1000,
          withRunIn: true,
        };
        const read = yield* texts.pages(range);
        expect(blockTexts(read)).toEqual(lines.slice(30, 35));
        const cut = yield* texts.pages({ ...range, maxCharacters: 5 });
        expect(blockTexts(cut)).toEqual(lines.slice(30, 32));
        for (const file of ["unread", "missing"] as const) {
          yield* texts.progress([{ itemID: 12, file }]);
          const other = yield* texts.facts(12);
          expect(other).toEqual({
            _tag: "Unread",
            file,
          });
        }
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "tells of each page whether its text can be trusted, and gives each paragraph an anchor at its start",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const { pages, ...facts } = printedRecord([
          [
            "Rivers carry sand from the hills to the",
            "sea in each season.",
            "Table 1",
            "The delta grows.",
            "-",
          ],
          [],
          ["Glaciers melt."],
          [],
        ]);
        const [printed, scanned, broken] = pages as ReadPage[];
        yield* texts.keep(pdf(11, "PDF00001", "rivers"), {
          parts: encodeRecord({
            ...facts,
            pages: [
              {
                ...printed!,
                lines: printed!.lines.map((line, at) => ({
                  ...line,
                  endsParagraph: at > 0,
                })),
              },
              scanned!,
              {
                ...broken!,
                quality: { chars: 100, invisible: 0, noUnicode: 1 },
              },
              { status: "failed" },
            ],
          }),
          pageCount: 4,
          textPages: 2,
        });

        const read = yield* texts.pages({
          itemID: 11,
          first: 0,
          end: 4,
          maxCharacters: 1000,
          withRunIn: true,
        });
        expect(read.map(({ quality }) => quality)).toEqual([
          "read",
          "scanned-no-text",
          "broken-cmap",
          "failed",
        ]);
        expect(blockTexts(read)).toEqual([
          "Rivers carry sand from the hills to the\nsea in each season.",
          "Table 1",
          "The delta grows.",
          "-",
          "Glaciers melt.",
        ]);
        const anchors = read[0]!.blocks.map(({ anchor }) => anchor);
        expect(anchors).toMatchObject([
          {
            exact: "Rivers carry sand from the hills",
            prefix: "",
            suffix: "",
            hint: { pageIndex: 0, at: 0, md5: "rivers" },
          },
          {
            exact: "Table 1",
            prefix: "rom the hills to the sea in each season. ",
            suffix: " The delta grows.",
          },
          { exact: "The delta grows.", prefix: "", suffix: "" },
          { exact: "" },
        ]);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  const SEASONS = [
    [
      "River Studies",
      "¶Lakes rest.",
      "¶The delta grows in each wet season",
      NOTE,
    ],
    ["River Studies", "and shrinks in each dry one.", "¶Ice melts."],
    ["River Studies", "¶Hills erode."],
  ];
  const WHOLE =
    "The delta grows in each wet season\nand shrinks in each dry one.";

  it.effect.each([
    {
      what: "whole on the page where it starts, past a note and a running head",
      pages: SEASONS,
      range: { first: 0, end: 2 },
      blocks: [
        ["Lakes rest.", WHOLE, NOTE],
        ["(in an earlier block)", "Ice melts."],
      ],
      anchor: {
        exact: "The delta grows in each wet season",
        hint: { pageIndex: 0, endPageIndex: 1 },
      },
    },
    {
      what: "whole when the range ends inside it",
      pages: SEASONS,
      range: { first: 0, end: 1 },
      blocks: [["Lakes rest.", WHOLE, NOTE]],
      anchor: { hint: { pageIndex: 0, endPageIndex: 1 } },
    },
    {
      what: "from the page start when the range starts inside it",
      pages: SEASONS,
      range: { first: 1, end: 3 },
      blocks: [
        ["(rest) and shrinks in each dry one.", "Ice melts."],
        ["Hills erode."],
      ],
      anchor: { exact: "Ice melts.", hint: { pageIndex: 1 } },
    },
    {
      what: "with a link of words from both pages when it starts at the page end",
      pages: [
        ["River Studies", "¶Lakes rest.", "¶The del\u{ad}", NOTE],
        ["River Studies", "ta grows and shrinks in each season."],
        ["River Studies", "¶Hills erode."],
      ],
      range: { first: 0, end: 2 },
      blocks: [
        ["Lakes rest.", "The delta grows and shrinks in each season.", NOTE],
        ["(in an earlier block)"],
      ],
      anchor: {
        exact: "The delta grows and shrinks in each",
        prefix: "River Studies Lakes rest. ",
        hint: { pageIndex: 0, endPageIndex: 1 },
      },
    },
  ])(
    "gives a paragraph over a page end $what",
    ({ pages, range, blocks, anchor }) =>
      Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "delta"), recordWithNotes(pages));
        const read = yield* texts.pages({
          itemID: 11,
          ...range,
          maxCharacters: 1000,
          withRunIn: true,
        });
        expect(read.map(withMarks)).toEqual(blocks);
        expect(read[0]!.blocks[1]!.anchor).toMatchObject(anchor);
      }).pipe(Effect.provide(layerWindow(SEED))),
  );

  it.effect("gives a reader who has the page before no text again", () =>
    Effect.gen(function* () {
      const texts = yield* PdfTexts;
      yield* texts.library;
      yield* texts.keep(pdf(11, "PDF00001", "delta"), recordWithNotes(SEASONS));
      const read = yield* texts.pages({
        itemID: 11,
        first: 1,
        end: 3,
        maxCharacters: 1000,
        withRunIn: false,
      });
      expect(read.map(withMarks)).toEqual([
        ["(in an earlier block)", "Ice melts."],
        ["Hills erode."],
      ]);
    }).pipe(Effect.provide(layerWindow(SEED))),
  );

  it.effect(
    "tells of a picture under a running head that the page has no text",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "tables"), {
          parts: encodeRecord(
            printedRecord([
              ["73 RADIOISOTOPES Vol. 72, No. 1", "The dose is in Table 1."],
              ["74 RADIOISOTOPES Vol. 72, No. 1"],
              ["75 RADIOISOTOPES Vol. 72, No. 1"],
            ]),
          ),
          pageCount: 3,
          textPages: 3,
        });

        const read = yield* texts.pages({
          itemID: 11,
          first: 0,
          end: 3,
          maxCharacters: 1000,
          withRunIn: true,
        });
        expect(read).toMatchObject([
          { quality: "read", blocks: [{ text: "The dose is in Table 1." }] },
          { quality: "scanned-no-text", blocks: [] },
          { quality: "scanned-no-text", blocks: [] },
        ]);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "gives the outline with the level, the page and the clean title of each entry, and no blank page label",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const entry = (title: string, parent: number | null, page: number) => ({
          title,
          parent,
          target: { page, x: null, y: null },
        });
        yield* texts.keep(pdf(12, "PDF00002", "outlined"), {
          ...RIVERS,
          parts: encodeRecord(
            printedRecord([["One"], ["Two"], ["Three"]], {
              detectedLabels: ["", "-", "iii"],
              outline: [
                entry("Lakes\r", null, 0),
                entry("Water\u0092depth", 0, 1),
                { ...entry("Fo\u0007od-\u0084web", 0, 0), target: null },
                entry("Rivers", null, 3),
              ],
            }),
          ),
        });

        const outline = yield* texts.outline(12);
        expect(outline).toEqual([
          { title: "Lakes", level: 1, pageIndex: 0 },
          { title: "Water depth", level: 2, pageIndex: 1 },
          { title: "Food-web", level: 2, pageIndex: null },
          { title: "Rivers", level: 1, pageIndex: null },
        ]);
        const facts = yield* texts.facts(12);
        expect(facts).toMatchObject({ pageLabels: [null, null, "iii"] });
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "gives the record of a PDF with no bookmarks after it is read",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const unread = yield* texts.unoutlined("RVERSPDF");
        expect(unread).toBeNull();

        yield* texts.keep(pdf(11, "RVERSPDF", "rivers"), RIVERS);
        const found = yield* texts.unoutlined("RVERSPDF");
        expect(found).toMatchObject({ md5: "rivers" });
        const parts = yield* texts.recordParts(found!.textID);
        expect(parts.map((part) => inflateRawSync(part).toString())).toEqual(
          RIVERS.parts,
        );
      },
      Effect.provide(layerWindow(KEYED)),
    ),
  );

  it.effect(
    "knows the MD5 of a PDF only while its size and time are those of the stored text",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const file = pdf(11, "RVERSPDF", "rivers");
        yield* texts.keep(file, RIVERS);
        const md5Of = (stamp: { size: number; modifiedMs: number }) =>
          texts.storedMd5({ attachmentKey: "RVERSPDF", stamp });

        const { size, modifiedMs } = file;
        const same = yield* md5Of({ size, modifiedMs });
        expect(same).toBe("rivers");
        const resized = yield* md5Of({ size: size + 1, modifiedMs });
        expect(resized).toBeNull();
        const later = yield* md5Of({ size, modifiedMs: modifiedMs + 1 });
        expect(later).toBeNull();
        const unread = yield* texts.storedMd5({
          attachmentKey: "LAKESPDF",
          stamp: { size, modifiedMs },
        });
        expect(unread).toBeNull();
      },
      Effect.provide(layerWindow(KEYED)),
    ),
  );

  it.effect(
    "lists the PDFs with a text of this version of the extraction, and no scan",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const listed = Effect.map(PdfTexts, (texts) => texts.withText).pipe(
        Effect.flatten,
        Effect.map((pdfs) => pdfs.map(({ textID: _textID, ...pdf }) => pdf)),
      );
      const before = yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "rivers"), RIVERS);
        yield* texts.keep(pdf(12, "PDF00002", "scan"), {
          parts: encodeRecord(printedRecord([[]])),
          pageCount: 1,
          textPages: 0,
        });
        return yield* listed;
      }).pipe(Effect.provide(layerWindow(SEED, store)));
      expect(before).toEqual([
        {
          key: "PDF00001",
          library: null,
          md5: "rivers",
          pageCount: 3,
          textPages: 3,
        },
      ]);

      using sqlite = new DatabaseSync(join(root, `${store}.sqlite`));
      sqlite.exec("update pdfText set version = version - 1");
      const after = yield* listed.pipe(
        Effect.provide(layerWindow(SEED, store)),
      );
      expect(after).toEqual([]);
    }),
  );

  it.effect(
    "gives no record of a PDF that has bookmarks, or that has no text",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "RVERSPDF", "outlined"), {
          ...RIVERS,
          parts: encodeRecord(
            printedRecord([["One"]], {
              outline: [{ title: "One", parent: null, target: null }],
            }),
          ),
        });
        yield* texts.keep(pdf(12, "LAKESPDF", "scan"), {
          parts: encodeRecord(printedRecord([[]])),
          pageCount: 1,
          textPages: 0,
        });

        const outlined = yield* texts.unoutlined("RVERSPDF");
        expect(outlined).toBeNull();
        const scan = yield* texts.unoutlined("LAKESPDF");
        expect(scan).toBeNull();
      },
      Effect.provide(layerWindow(KEYED)),
    ),
  );

  it.effect(
    "asks for a PDF again whose text is of an earlier version of the extraction, and finds the new text only",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const file = pdf(11, "PDF00001", "rivers");
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(file, RIVERS);
      }).pipe(Effect.provide(layerWindow(SEED, store)));
      using sqlite = new DatabaseSync(join(root, `${store}.sqlite`));
      sqlite.exec("update pdfText set version = version - 1");

      const read = yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const stored = yield* texts.stored;
        const [listed] = (yield* texts.library)!;
        const known = yield* texts.keep(file, undefined);
        yield* texts.keep(file, NUMBERED);
        const earlier = yield* pagesFor("delta");
        const found = yield* pagesFor("glacier");
        return {
          stored,
          held: listed!.held,
          known,
          earlier,
          found: found.length,
        };
      }).pipe(Effect.provide(layerWindow(SEED, store)));
      expect(read).toEqual({
        stored: { searchable: 0, unindexed: 0 },
        held: null,
        known: null,
        earlier: [],
        found: 1,
      });
    }),
  );

  it.effect(
    "reads and finds a PDF while the text of another one is of a version that it cannot decode",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const rivers = pdf(11, "PDF00001", "rivers");
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(rivers, RIVERS);
        yield* texts.keep(pdf(12, "PDF00002", "glaciers"), NUMBERED);
      }).pipe(Effect.provide(layerWindow(SEED, store)));
      using sqlite = new DatabaseSync(join(root, `${store}.sqlite`));
      sqlite.exec(`
        update pdfText set version = version - 1, rules = 0;
        update pdfTextPart set data = x'00';`);

      const found = yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(rivers, RIVERS);
        return yield* pagesFor("is");
      }).pipe(Effect.provide(layerWindow(SEED, store)));
      expect(new Map(found.map(({ key, marked }) => [key, marked]))).toEqual(
        new Map([
          ["PDF00001", ["is"]],
          ["PDF00002", []],
        ]),
      );
    }),
  );

  it.effect(
    "makes the page index of a store again when its table has other columns, and fills the store after a delete",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const rivers = pdf(11, "PDF00001", "rivers");
      const window = <A, E>(use: Effect.Effect<A, E, PdfTexts>) =>
        use.pipe(Effect.provide(layerWindow(SEED, store)));
      yield* window(
        Effect.gen(function* () {
          const texts = yield* PdfTexts;
          yield* texts.library;
          yield* texts.keep(rivers, RIVERS);
        }),
      );
      using sqlite = new DatabaseSync(join(root, `${store}.sqlite`), {
        allowExtension: true,
      });
      loadSearchTokenizer(sqlite, LIBRARY!);
      sqlite.exec(`
        drop table pageIndex;
        create virtual table pageIndex using fts5(
          text, tokenize = 'zotlit', content = '', contentless_delete = 1);`);

      const found = yield* window(
        Effect.gen(function* () {
          const texts = yield* PdfTexts;
          yield* Effect.repeat(texts.stored, {
            until: (stored) => stored?.unindexed === 0,
          });
          const phrases = yield* pagesFor('"deep sea"');
          yield* texts.deleteAll;
          const deleted = yield* pagesFor('"deep sea"');
          yield* texts.library;
          yield* texts.keep(rivers, RIVERS);
          const again = yield* pagesFor('"deep sea"');
          return [phrases, deleted, again].map(({ length }) => length);
        }),
      );
      expect(found).toEqual([1, 0, 1]);
    }),
  );

  it.effect(
    "says how many PDFs a search covers while their pages are indexed again, and that it covers all at the end",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const glaciers = pdf(12, "PDF00002", "glaciers");
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "rivers"), RIVERS);
        yield* texts.keep(glaciers, NUMBERED);
        const coverage = Effect.map(
          texts.find(findRequest("glacier", { kinds: ["page"] })),
          ({ indexes }) => {
            expect(indexes[0]).not.toHaveProperty("pdfsReadBefore");
            return indexes[0]!.state;
          },
        );
        const files = (glaciersFile: PdfFileState["file"]) =>
          [
            { itemID: 11, file: "read" },
            { itemID: 12, file: glaciersFile },
          ] as const;
        using otherWindow = new DatabaseSync(join(root, `${store}.sqlite`));
        otherWindow.exec("update pdfText set rules = 0 where md5 = 'glaciers'");
        const seen = [];
        for (const file of ["unread", "read"] as const)
          seen.push([yield* texts.progress(files(file)), yield* coverage]);
        yield* texts.keep(glaciers, undefined);
        seen.push([yield* texts.progress(files("read")), yield* coverage]);

        const oneOfTwo = { _tag: "Building", done: 1, total: 2 };
        expect(seen).toEqual([
          [{ ...NO_PDFS, searchable: 1, unread: 1 }, oneOfTwo],
          [{ ...NO_PDFS, searchable: 1, unindexed: 1 }, oneOfTwo],
          [
            { ...NO_PDFS, searchable: 2 },
            { _tag: "Ready", updating: false },
          ],
        ]);
      }).pipe(Effect.provide(layerWindow(SEED, store)));
    }),
  );

  it.each<
    [
      file: PdfFileState["file"],
      text:
        | "none"
        | "scan"
        | "unindexed"
        | "older tokenizer"
        | "indexed"
        | "earlier version",
      state: keyof PdfCounts,
    ]
  >([
    ["unread", "none", "unread"],
    ["unread", "unindexed", "unread"],
    ["unread", "indexed", "unread"],
    ["read", "indexed", "searchable"],
    ["read", "unindexed", "unindexed"],
    ["read", "older tokenizer", "unindexed"],
    ["read", "scan", "noText"],
    ["read", "none", "unread"],
    ["failed", "none", "noText"],
    ["missing", "none", "fileMissing"],
    ["missing", "earlier version", "fileMissing"],
    ["missing", "indexed", "searchable"],
  ])(
    "counts a PDF one time, with the file %s and the text %s as %s",
    (file, text, state) => {
      using store = memoryStore();
      const { db } = store;
      const sourceID = "/zotero.sqlite";
      const pdfFile = { ...pdf(11, "PDF00001", "rivers"), sourceID };
      if (text !== "none")
        keepPdfText(db, pdfFile, {
          parts: plainParts(RIVERS.parts),
          pageCount: 3,
          textPages: text === "scan" ? 0 : 3,
        });
      if (text !== "unindexed")
        for (const _ of settleTexts(db, {
          ...TOKENIZER_1,
          tokenizer: text === "older tokenizer" ? 0 : 1,
        }));
      if (text === "earlier version")
        db.run("update pdfText set version = version - 1");

      const counts = pdfCounter(db, 1).listed(sourceID, [{ itemID: 11, file }]);
      expect(counts).toEqual({ ...NO_PDFS, [state]: 1 });
    },
  );

  it("counts the PDFs again after a write of this window or of another one, and not before", () => {
    const path = join(root, `${++stores}.sqlite`);
    using own = openedStore(path);
    using other = openedStore(path);
    const { db } = own;
    const sourceID = "/zotero.sqlite";
    const counter = pdfCounter(db, 1);
    const files = [{ itemID: 11, file: "read" }] as const;
    const counts = () => [
      counter.listed(sourceID, files),
      counter.stored(sourceID),
    ];
    const rivers = { ...pdf(11, "PDF00001", "rivers"), sourceID };
    const record = { ...RIVERS, parts: plainParts(RIVERS.parts) };

    for (const [write, state] of [
      [() => keepPdfText(db, rivers, record), "unindexed"],
      [() => [...settleTexts(db, TOKENIZER_1)], "searchable"],
      [() => other.db.run("update pdfText set rules = 0"), "unindexed"],
      [() => [...settleTexts(other.db, TOKENIZER_1)], "searchable"],
      [() => deletePdfTexts(other.db), "unread"],
    ] as const) {
      const before = counts();
      write();
      const [listed, stored] = counts();
      expect(listed).toEqual({ ...NO_PDFS, [state]: 1 });
      expect(stored).toEqual({
        searchable: listed!.searchable,
        unindexed: listed!.unindexed,
      });
      expect(listed).not.toBe(before[0]);
      expect(counts()[0]).toBe(listed);
      expect(counts()[1]).toBe(stored);
    }
  });

  it.effect(
    "finds and marks a compound over a line end",
    Effect.fnUntraced(function* () {
      const pages = [["Each self-report and self\u{ad}", "report"]];
      const found = yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "report"), {
          parts: encodeRecord(printedRecord(pages)),
          pageCount: 1,
          textPages: 1,
        });
        return yield* pagesFor('"and self-report"');
      }).pipe(Effect.provide(layerWindow(SEED)));
      expect(found).toMatchObject([{ marked: ["and self-report"] }]);
    }),
  );

  it.effect(
    "finds a word and a phrase over a page end on the page where they start, and marks them",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "demonstrated"), {
          parts: encodeRecord(
            printedRecord([
              ["We have demon\u{ad}"],
              ["strated a small effect."],
            ]),
          ),
          pageCount: 2,
          textPages: 2,
        });

        const word = yield* pagesFor("demonstrated");
        expect(word).toMatchObject([
          { pageIndex: 0, marked: ["demon\u{ad}strated"] },
        ]);
        const phrase = yield* pagesFor('"have demonstrated a small"');
        expect(phrase).toMatchObject([
          { pageIndex: 0, marked: ["have demon\u{ad}strated a small"] },
        ]);
        const [onNext] = yield* pagesFor("effect");
        expect(onNext).toMatchObject({ pageIndex: 1, marked: ["effect"] });
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect.each([
    {
      what: "a phrase",
      words: '"wet season and shrinks"',
      marked: "wet season\nand shrinks",
    },
    {
      what: "a divided word",
      words: "demonstrated",
      marked: "demon\u{ad}strated",
    },
    {
      what: "the note itself",
      words: '"drew the map"',
      marked: "drew the map",
    },
    {
      what: "a note that goes on",
      words: '"map of 2 rivers"',
      marked: "map of\n2 rivers",
    },
  ])("finds $what at a page end with a note", ({ words, marked }) =>
    Effect.gen(function* () {
      const texts = yield* PdfTexts;
      yield* texts.library;
      yield* texts.keep(
        pdf(11, "PDF00001", "delta"),
        recordWithNotes([
          ["Ice melts in each wet season", "1 Marsh drew the map of"],
          ["2 rivers.", "and shrinks. Marsh has demon\u{ad}", "2 See Lee."],
          ["strated it, as Lee demonstrated."],
        ]),
      );
      const found = yield* pagesFor(words);
      expect(found.flatMap((page) => page.marked)).toContain(marked);
    }).pipe(Effect.provide(layerWindow(SEED))),
  );

  it.effect.each([
    {
      what: "past a short form and a number, without the sentences beside it",
      pages: [
        [
          "Lakes rest. Marsh et al. saw the",
          "delta in Fig. 3 at 3.5 m. Ice melts.",
        ],
      ],
      words: "delta",
      anchor: {
        exact: "Marsh et al. saw the delta in Fig. 3 at 3.5 m.",
        terms: ["delta"],
      },
    },
    {
      what: "in Chinese, over a line end",
      pages: [["湖泊很深。河流把泥沙", "带到三角洲。冰川融化。"]],
      words: "三角洲",
      anchor: { exact: "河流把泥沙带到三角洲。", terms: ["三角洲"] },
    },
    {
      what: "over the page end, further than the search marks",
      pages: [
        ["Lakes rest. The delta grows"],
        [
          "where the river leaves its sand and then its mud on the way to a",
          "very calm and shallow sea. Ice melts.",
        ],
      ],
      words: "delta",
      anchor: {
        exact:
          "The delta grows\nwhere the river leaves its sand and then its mud on the way to a very calm and shallow sea.",
        hint: { pageIndex: 0, endPageIndex: 1 },
      },
    },
    {
      what: "with the running heads of the whole page around it",
      pages: ["The delta grows.", "Lakes rest.", "Ice melts."].map(
        (sentence, at) => ["River Studies", sentence, `${at + 1}`],
      ),
      words: "delta",
      anchor: {
        exact: "The delta grows.",
        prefix: "River Studies ",
        suffix: " 1",
        hint: { pageIndex: 0, at: 12 / 27 },
      },
    },
    {
      what: "over the page end, with the running heads beside it",
      pages: [
        ["River Studies", "The delta grows where the", "1"],
        ["River Studies", "river leaves its sand.", "2"],
        ["River Studies", "Ice melts.", "3"],
      ],
      words: "delta",
      anchor: {
        exact: "The delta grows where the\nriver leaves its sand.",
        prefix: "River Studies ",
        suffix: " 2",
        hint: { pageIndex: 0, endPageIndex: 1, at: 12 / 34 },
      },
    },
  ])("links a hit to its sentence: $what", ({ pages, words, anchor }) =>
    Effect.gen(function* () {
      const texts = yield* PdfTexts;
      yield* texts.library;
      yield* texts.keep(pdf(11, "PDF00001", "sentences"), {
        parts: encodeRecord(printedRecord(pages)),
        pageCount: pages.length,
        textPages: pages.length,
      });
      const request = findRequest(words, { kinds: ["page"] });
      const { hits } = yield* texts.find(request);
      const marks = yield* texts.marks({ terms: request.terms, units: hits });
      expect(rowMatch(hits[0]!, marks[0]!).anchor).toMatchObject(anchor);
    }).pipe(Effect.provide(layerWindow(SEED))),
  );

  it.effect(
    "tells of garbled text in the body of a page, in the page and in a hit on it, but not of a garbled running head",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const garbled = "อᖃለ৩ᔭढੳ ᅓ";
        yield* texts.keep(pdf(11, "PDF00001", "garbled"), {
          parts: encodeRecord(
            printedRecord([
              [garbled, "The river carries sand.", "1"],
              [garbled, "The river meets the sea.", garbled, "Ice melts.", "2"],
              [garbled, "The river dries.", "3"],
            ]),
          ),
          pageCount: 3,
          textPages: 3,
        });
        const expected = ["read", "broken-cmap", "read"];

        const read = yield* texts.pages({
          itemID: 11,
          first: 0,
          end: 3,
          maxCharacters: 1000,
          withRunIn: true,
        });
        expect(read.map(({ quality }) => quality)).toEqual(expected);

        const request = findRequest("river", { kinds: ["page"] });
        const { hits } = yield* texts.find(request);
        const marks = yield* texts.marks({ terms: request.terms, units: hits });
        const matches = hits
          .map((hit, at) => rowMatch(hit, marks[at]!))
          .toSorted((a, b) => a.pageIndex! - b.pageIndex!);
        expect(matches.map(({ quality = "read" }) => quality)).toEqual(
          expected,
        );
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it("gives a page to the attachments of the library that is open, not to those of another with the same file", () => {
    using store = memoryStore();
    const { db } = store;
    const record = { ...RIVERS, parts: plainParts(RIVERS.parts) };
    keepPdfText(
      db,
      { ...pdf(11, "PDF00001", "rivers"), sourceID: "/one.sqlite" },
      record,
    );
    keepPdfText(
      db,
      { ...pdf(12, "PDF00002", "rivers"), sourceID: "/other.sqlite" },
      record,
    );
    for (const _ of settleTexts(db, TOKENIZER_1));

    const rows = matchingPages(db, "/other.sqlite", {
      match: "delta",
      attachmentIDs: null,
    });
    expect(rows.map(({ itemID }) => itemID)).toEqual([12]);
  });

  const keepRivers = (db: ZoteroWriteDatabase) => {
    keepPdfText(
      db,
      { ...pdf(11, "PDF00001", "rivers"), sourceID: "/zotero.sqlite" },
      { ...RIVERS, parts: plainParts(RIVERS.parts) },
    );
    for (const _ of settleTexts(db, TOKENIZER_1));
  };
  const pagesWithDelta = (db: ZoteroWriteDatabase) =>
    matchingPages(db, "/zotero.sqlite", {
      match: "delta",
      attachmentIDs: null,
    }).map(({ itemID, pageIndex }) => [itemID, pageIndex]);

  const pageRows = (db: ZoteroWriteDatabase) => ({
    ends: endsRows((text) => db.all(text), "page"),
    unpaired: unpairedRows((text) => db.all(text), "page"),
  });
  const writtenRows = (db: ZoteroWriteDatabase) =>
    db.get<{ rows: number }>("select total_changes() as rows")!.rows;
  const pageIndexWith = (columns: string) =>
    `create virtual table pageIndex using fts5(
    ${columns}, tokenize = 'zotlit', content = '', contentless_delete = 1,
    prefix = '5')`;

  it.each([
    {
      why: "only its prefix length differs",
      tokenizer: 1,
      change: ["drop table pageIndex", pageIndexWith("text, seam")],
    },
    {
      why: "a newer tokenizer made it with other columns",
      tokenizer: 2,
      change: ["drop table pageIndex", pageIndexWith("text")],
    },
    {
      why: "it has no ends table",
      tokenizer: 1,
      change: ["drop table pageEnds"],
    },
  ])(
    "makes the page index again one time from the records when $why",
    ({ tokenizer, change }) => {
      using store = memoryStore();
      const { db } = store;
      const settle = () => {
        openPdfTextStore(db, 1);
        for (const _ of settleTexts(db, TOKENIZER_1));
      };
      openPdfTextStore(db, tokenizer);
      keepRivers(db);
      for (const statement of change) db.run(statement);

      settle();
      expect(pagesWithDelta(db)).toEqual([[11, 2]]);
      const { ends, unpaired } = pageRows(db);
      expect([ends.size, unpaired]).toEqual([3, []]);

      const before = writtenRows(db);
      settle();
      expect(writtenRows(db)).toBe(before);
    },
  );

  it("writes the words and their ends with each page, without the words of the next page, and removes them with the text", () => {
    using store = memoryStore();
    const { db } = store;
    const rows = () => [...pageRows(db).ends.values()];
    keepRivers(db);

    expect(rows()).toEqual([
      "a deep iver river runs the to",
      "ater cold sea water with",
      "a delta elta flat is line of ords other the ther words",
    ]);
    expect(pageRows(db).unpaired).toEqual([]);

    syncAttachments(db, { sourceID: "/zotero.sqlite", nowMs: 0 }, []);
    for (const _ of settleTexts(db, TOKENIZER_1));
    expect([rows(), pageRows(db).unpaired]).toEqual([[], []]);

    keepRivers(db);
    deletePdfTexts(db);
    expect([rows(), pageRows(db).unpaired]).toEqual([[], []]);
  });

  it("keeps the page index of a newer tokenizer when its tables are the same", () => {
    using store = memoryStore();
    const { db } = store;
    openPdfTextStore(db, 2);
    keepRivers(db);

    openPdfTextStore(db, 1);

    expect(pagesWithDelta(db)).toEqual([[11, 2]]);
  });

  it("indexes the pages again that a window with an older tokenizer wrote to the index of this one", () => {
    using store = memoryStore();
    const { db } = store;
    openPdfTextStore(db, 2);
    keepRivers(db);
    db.run("delete from pageIndex");
    db.run(
      "insert into pageIndex (rowid, text) select pageID, 'other tokens' from pageUnit",
    );
    expect(pagesWithDelta(db)).toEqual([]);

    for (const _ of settleTexts(db, { ...TOKENIZER_1, tokenizer: 2 }));
    expect(pagesWithDelta(db)).toEqual([[11, 2]]);
    expect(pageRows(db).unpaired).toEqual([]);

    const before = writtenRows(db);
    for (const _ of settleTexts(db, TOKENIZER_1));
    expect(writtenRows(db)).toBe(before);
  });

  it.effect(
    "says that the page index is building while a PDF has pages of an older tokenizer, and finds them at the end",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "rivers"), RIVERS);
      }).pipe(Effect.provide(layerWindow(SEED, store)));
      using otherWindow = openedStore(join(root, `${store}.sqlite`));
      otherWindow.db.run("update pageUnit set tokenizer = 0");
      for (const table of ["pageIndex", "pageEnds"])
        otherWindow.db.run(`delete from ${table}`);

      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const search = Effect.map(
          texts.find(findRequest("delta", { kinds: ["page"] })),
          ({ hits, indexes }) => [hits.length, indexes[0]!.state],
        );
        const before = yield* search;
        expect(before).toEqual([0, { _tag: "Building", done: 0, total: 1 }]);

        yield* Effect.repeat(texts.stored, {
          until: (stored) => stored?.unindexed === 0,
        });
        const after = yield* search;
        expect(after).toEqual([1, { _tag: "Ready", updating: false }]);
      }).pipe(Effect.provide(layerWindow(SEED, store)));
    }),
  );

  it.effect(
    "gives the best pages of each PDF, however many pages of a book are better, and counts its other pages",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const keep = (file: PdfTextFile, lines: readonly string[]) =>
          texts.keep(file, {
            parts: encodeRecord(printedRecord(lines.map((line) => [line]))),
            pageCount: lines.length,
            textPages: lines.length,
          });
        const long = "is one word of a long line of this page";
        yield* keep(pdf(11, "PDF00001", "book"), [
          `A glacier ${long}.`,
          "Glacier ice.",
          `The glacier ${long}.`,
          "Glacier snow.",
        ]);
        yield* keep(pdf(12, "PDF00002", "paper"), [`One glacier ${long}.`]);

        const { hits, indexes } = yield* texts.find({
          ...findRequest("glacier", { kinds: ["page"] }),
          otherMatchesShown: 2,
        });
        const [best, ...others] = hits.filter(({ itemID }) => itemID === 11);
        expect(best!.unlisted).toBe(2);
        expect(
          new Set([best!, ...others].map(({ pageIndex }) => pageIndex)),
        ).toEqual(new Set([1, 3]));
        expect(hits.filter(({ itemID }) => itemID === 12)).toMatchObject([
          { pageIndex: 0 },
        ]);
        expect(indexes[0]!.cut).toBe(false);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  const DIGIT_WORDS = [
    "oak",
    "elm",
    "ash",
    "fir",
    "yew",
    "box",
    "bay",
    "fig",
    "gum",
    "nut",
  ];

  const keepLines = Effect.fnUntraced(function* (
    file: PdfTextFile,
    lines: readonly string[],
  ) {
    const texts = yield* PdfTexts;
    yield* texts.keep(file, {
      parts: encodeRecord(printedRecord(lines.map((line) => [line]))),
      pageCount: lines.length,
      textPages: lines.length,
    });
  });

  it.effect(
    "gives the pages with the letters inside a word last, the PDF with the most of them first, and marks the letters",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* keepLines(pdf(11, "PDF00001", "paper"), [
          "One paleoglacier.",
          "A page of other words.",
          "The glacier line.",
        ]);
        yield* keepLines(pdf(12, "PDF00002", "book"), [
          "A preglacial valley.",
          "A page of more words.",
          "Two subglacial lakes.",
        ]);
        const found = yield* pagesFor("glaci");
        expect(
          found.map(({ key, pageIndex, marked }) => [key, pageIndex, marked]),
        ).toEqual([
          ["PDF00001", 2, ["glacier"]],
          ["PDF00002", 0, ["glaci"]],
          ["PDF00002", 2, ["glaci"]],
          ["PDF00001", 0, ["glaci"]],
        ]);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "does not look inside words when the pages with the word fill the window, and says cut",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const numbered = (words: string, length: number) =>
          Array.from(
            { length },
            (_, page) =>
              // A line that each page repeats is a header, and is no text.
              `${words} ${Array.from(String(page), (digit) => DIGIT_WORDS[Number(digit)]).join(" ")}`,
          );
        yield* keepLines(pdf(11, "PDF00001", "book"), [
          ...numbered("works", UNIT_WINDOW),
          "A network.",
        ]);
        const found = (words: string) =>
          texts.find({
            ...findRequest(words, { kinds: ["page"] }),
            otherMatchesShown: 1,
          });
        const full = yield* found("work");
        expect(full).toMatchObject({
          hits: [{ unlisted: UNIT_WINDOW - 1 }],
          indexes: [{ cut: true }],
        });
        expect(full.hits).toHaveLength(1);
        const quoted = yield* found('"works"');
        expect(quoted.indexes).toMatchObject([{ cut: false }]);

        yield* keepLines(
          pdf(12, "PDF00002", "paper"),
          numbered("works works", 101),
        );
        const { hits, indexes } = yield* texts.find({
          ...findRequest("work", { kinds: ["page"] }),
          most: 1,
        });
        expect(hits[0]).toMatchObject({ itemID: 12 });
        expect(indexes).toEqual(full.indexes);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "gives two papers with the same bytes one text, and forgets it when a window no longer has their PDFs",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const other = pdf(12, "PDF00002", "rivers");

      const kept = Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        const before = yield* texts.keep(other, undefined);
        yield* texts.keep(pdf(11, "PDF00001", "rivers"), RIVERS);
        const after = yield* texts.keep(other, undefined);
        const found = yield* pagesFor("delta");
        return { before, after, papers: found.map((hit) => hit.parentItemID) };
      }).pipe(Effect.provide(layerWindow(SEED, store)));
      const { before, after, papers } = yield* kept;
      expect(before).toBeNull();
      expect(after).toEqual({ size: 10, modifiedMs: 5 });
      expect(new Set(papers)).toEqual(new Set([1, 2]));

      const forgotten = Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const library = yield* texts.library;
        // The answer to this call comes after the store forgot the texts with no file.
        yield* texts.keep(pdf(13, "PDF00003", "lakes"), RIVERS);
        return { library, text: yield* texts.keep(other, undefined) };
      }).pipe(Effect.provide(layerWindow(seedWorksSql([]), store)));
      const later = yield* forgotten;
      expect(later).toEqual({ library: [], text: null });
    }),
  );

  it.effect(
    "makes no store for a search with no Reader, and finds the texts of an earlier reading",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const search = Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const stored = yield* texts.stored;
        const { hits, indexes } = yield* texts.find(
          findRequest("delta", { kinds: ["page"] }),
        );
        const { state, pdfsReadBefore } = indexes[0]!;
        return { stored, hits: hits.length, state, pdfsReadBefore };
      });
      const before = yield* search.pipe(
        Effect.provide(layerWindow(SEED, store)),
      );
      expect(before).toMatchObject({
        stored: { searchable: 0, unindexed: 0 },
        hits: 0,
        pdfsReadBefore: 0,
      });
      expect(before.state._tag).toBe("Unavailable");
      expect(existsSync(join(root, `${store}.sqlite`))).toBe(false);

      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(pdf(11, "PDF00001", "rivers"), RIVERS);
      }).pipe(Effect.provide(layerWindow(SEED, store)));
      const after = yield* search.pipe(
        Effect.provide(layerWindow(SEED, store)),
      );
      expect(after).toEqual({
        stored: { searchable: 1, unindexed: 0 },
        hits: 1,
        state: { _tag: "Ready", updating: false },
        pdfsReadBefore: 1,
      });
    }),
  );

  it.effect(
    "says that the reading is off only after it stops, not after a look at the stored texts",
    Effect.fnUntraced(
      function* () {
        const texts = yield* PdfTexts;
        const file = pdf(11, "PDF00001", "rivers");
        yield* texts.library;
        yield* texts.keep(file, RIVERS);
        yield* texts.progress([{ itemID: file.itemID, file: "read" }]);
        const pageIndex = Effect.map(
          texts.find(findRequest("delta", { kinds: ["page"] })),
          ({ indexes }) => indexes[0]!,
        );

        yield* texts.stored;
        const on = yield* pageIndex;
        expect(on.state).toEqual({ _tag: "Ready", updating: false });
        expect(on.pdfsReadBefore).toBeUndefined();

        yield* texts.stopReading;
        const off = yield* pageIndex;
        expect(off.pdfsReadBefore).toBe(1);
      },
      Effect.provide(layerWindow(SEED)),
    ),
  );

  it.effect(
    "gives no text of an earlier file after the file of a PDF changed, and asks for a new reading one time",
    Effect.fnUntraced(function* () {
      const { path, readPdf, layer } = libraryOnDisk();
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const events = yield* followEvents;
        const answers = Effect.gen(function* () {
          const { hits, indexes } = yield* texts.find(
            findRequest("delta", { kinds: ["page"] }),
          );
          const facts = yield* texts.facts(11);
          const outline = yield* texts.outline(11);
          const stored = yield* texts.stored;
          const { state, pdfsReadBefore } = indexes[0]!;
          return {
            pages: hits.length,
            outline: outline.length,
            facts,
            stored,
            state,
            pdfsReadBefore,
          };
        });
        yield* readPdf;
        const before = yield* answers;
        expect(before).toMatchObject({
          pages: 1,
          outline: 1,
          facts: { _tag: "Read" },
          stored: { searchable: 1 },
          state: { _tag: "Ready" },
        });

        writeFileSync(path, "lakes and rivers");
        const nothing = {
          pages: 0,
          outline: 0,
          facts: { _tag: "Unread", file: "changed" },
          stored: { searchable: 0, unindexed: 0 },
        };
        const on = yield* answers;
        expect(on).toEqual({
          ...nothing,
          state: { _tag: "Building", done: 0, total: 1 },
        });
        yield* texts.progress([{ itemID: 11, file: "failed" }]);
        const failed = yield* answers;
        expect(failed).toMatchObject(nothing);
        yield* texts.stopReading;
        const off = yield* answers;
        expect(off).toMatchObject({ ...nothing, pdfsReadBefore: 0 });
        expect(events.filter((tag) => tag === "pdf-file-changed")).toHaveLength(
          1,
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "asks for a new reading of a changed PDF when only the stored texts are counted",
    Effect.fnUntraced(function* () {
      const { path, readPdf, layer } = libraryOnDisk();
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        const events = yield* followEvents;
        yield* readPdf;
        writeFileSync(path, "lakes and rivers");
        yield* texts.stored;
        yield* texts.stored;
        expect(events.filter((tag) => tag === "pdf-file-changed")).toHaveLength(
          1,
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "lets the library answer while a page search waits for a slow disk",
    Effect.fnUntraced(function* () {
      const { path, readPdf, layer } = libraryOnDisk();
      yield* Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* readPdf;
        const disk = Promise.withResolvers<void>();
        const asked = yield* Deferred.make<void>();
        statHold.until = (statPath) => {
          if (statPath !== path) return Promise.resolve();
          Deferred.doneUnsafe(asked, Effect.void);
          return disk.promise;
        };
        onTestFinished(() => {
          statHold.until = null;
        });
        const search = yield* texts
          .find(findRequest("delta", { kinds: ["page"] }))
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.race(Deferred.await(asked), Fiber.await(search));
        const { borrow } = yield* Connection;
        const rivers = yield* Effect.flatMap(borrow, (client) =>
          read(client, (c) => getItemIDsByKey(c, 1, ["PAPER001"])),
        );
        expect(rivers).toHaveLength(1);
        expect(search.pollUnsafe()).toBeUndefined();

        disk.resolve();
        const { hits } = yield* Fiber.join(search);
        expect(hits).toHaveLength(1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it("forgets the files of a library that no vault used for 30 days, but not those of the one that a vault opens now, and only the texts that no other library has", () => {
    using store = memoryStore();
    const { db } = store;
    const DAY = 24 * 60 * 60 * 1000;
    const NOW = 100 * DAY;
    const record = { ...RIVERS, parts: plainParts(RIVERS.parts) };
    const usedBefore = { "/own": 31, "/recent": 29, "/old": 31 };
    const filesOfSource = {
      "/own": ["shared"],
      "/recent": ["recent"],
      "/old": ["shared", "old"],
    };
    for (const [sourceID, days] of Object.entries(usedBefore))
      syncAttachments(db, { sourceID, nowMs: NOW - days * DAY }, []);
    for (const [sourceID, texts] of Object.entries(filesOfSource))
      for (const [at, md5] of texts.entries())
        keepPdfText(
          db,
          { ...pdf(11 + at, `PDF0000${at + 1}`, md5), sourceID },
          record,
        );

    syncAttachments(db, { sourceID: "/own", nowMs: NOW }, [
      pdf(11, "PDF00001", "shared"),
    ]);
    for (const _ of settleTexts(db, TOKENIZER_1));

    const column = (statement: string) =>
      db.all<{ value: string }>(statement).map(({ value }) => value);
    expect(column("select sourceID as value from pdfFile order by 1")).toEqual([
      "/own",
      "/recent",
    ]);
    expect(column("select md5 as value from pdfText order by 1")).toEqual([
      "recent",
      "shared",
    ]);
  });

  it.effect(
    "gives the disk back when the texts are deleted while another window has them open, and both windows go on with an empty store",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const file = pdf(11, "PDF00001", "rivers");
      const words = Array.from(
        { length: 20_000 },
        (_, at) => `w${(at * 7919).toString(36)}`,
      ).join(" ");
      const large = {
        parts: encodeRecord(printedRecord([[words]])),
        pageCount: 1,
        textPages: 1,
      };
      const windowOf = Effect.map(
        Layer.build(layerWindow(SEED, store)),
        (context) => Context.get(context, PdfTexts),
      );
      const [own, other] = [yield* windowOf, yield* windowOf];
      yield* own.library;
      yield* own.keep(file, large);
      yield* other.library;
      const before = yield* own.bytes;

      yield* own.deleteAll;
      const { size } = statSync(join(root, `${store}.sqlite`));
      expect(size).toBeLessThan(before / 4);
      const after = {
        bytes: yield* other.bytes,
        stored: yield* other.stored,
        lateText: yield* own.keep(file, RIVERS),
        text: yield* other.keep(file, RIVERS),
      };
      expect(after).toEqual({
        bytes: 0,
        stored: { searchable: 0, unindexed: 0 },
        lateText: null,
        text: { size: 10, modifiedMs: 5 },
      });
      const found = yield* other.find(
        findRequest("delta", { kinds: ["page"] }),
      );
      expect(found.hits).toHaveLength(1);
    }),
  );

  it.effect(
    "replaces a damaged file, says so, and finds the text that is read again",
    Effect.fnUntraced(function* () {
      const store = String(++stores);
      const file = pdf(11, "PDF00001", "rivers");
      const inWindow = <A, E>(use: Effect.Effect<A, E, PdfTexts>) =>
        use.pipe(Effect.provide(layerWindow(SEED, store)));
      const readAgain = Effect.gen(function* () {
        const texts = yield* PdfTexts;
        yield* texts.library;
        yield* texts.keep(file, RIVERS);
        return yield* pagesFor("delta");
      });
      const before = yield* inWindow(readAgain);
      damageFile(join(root, `${store}.sqlite`));

      const { replaced, after } = yield* inWindow(
        Effect.gen(function* () {
          const texts = yield* PdfTexts;
          const event = yield* texts.changes!.pipe(
            Stream.filter(({ _tag }) => _tag === "search-file-replaced"),
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
          const after = yield* readAgain;
          return { replaced: yield* Fiber.join(event), after };
        }),
      );
      expect(before).toHaveLength(1);
      expect(after).toEqual(before);
      expect(replaced).toEqual(
        Option.some({ _tag: "search-file-replaced", file: "pdf-texts" }),
      );
    }),
  );

  it("has each page in the index after two windows index the same text at one time", () => {
    using store = memoryStore();
    const { db } = store;
    const pageCount = 450;
    const pages = Array.from({ length: pageCount }, (_, page) => [
      `river ${page.toString(2).replaceAll(/./gu, (bit) => (bit === "1" ? "a" : "b"))}`,
    ]);
    const sourceID = "/zotero.sqlite";
    keepPdfText(
      db,
      { ...pdf(11, "PDF00001", "rivers"), sourceID },
      {
        parts: plainParts(encodeRecord(printedRecord(pages))),
        pageCount,
        textPages: pageCount,
      },
    );

    const windows = [0, 0].map(() => settleTexts(db, TOKENIZER_1));
    for (const _ of [1, 2, 3]) windows[0]!.next();
    while (windows.map((steps) => steps.next()).some(({ done }) => !done));

    const rows = matchingPages(db, sourceID, {
      match: "river",
      attachmentIDs: null,
    });
    expect(rows).toHaveLength(pageCount);
  });

  const keepBook = (
    db: ZoteroWriteDatabase,
    pages: Parameters<typeof printedRecord>[0],
  ) =>
    keepPdfText(
      db,
      { ...pdf(11, "PDF00001", "book"), sourceID: "/zotero.sqlite" },
      {
        parts: plainParts(encodeRecord(printedRecord(pages))),
        pageCount: pages.length,
        textPages: pages.length,
      },
    );

  it("holds few pages of a long book at one time while it indexes the book", () => {
    using store = memoryStore();
    keepBook(
      store.db,
      Array.from({ length: 1000 }, () => Array<string>(40).fill("A river.")),
    );
    const heap = () => {
      collectGarbage();
      return process.memoryUsage().heapUsed;
    };
    const before = heap();
    let most = 0;
    for (const _ of settleTexts(store.db, TOKENIZER_1))
      most = Math.max(most, heap() - before);
    expect(most / 2 ** 20).toBeLessThan(8);
  });

  it("finds the words over each page end of a long book", () => {
    using store = memoryStore();
    const { db } = store;
    const wordOf = (page: number) =>
      Array.from(String(page), (digit) => "abcdefghij"[Number(digit)]).join("");
    const pages = Array.from({ length: 120 }, (_, page) => [
      `${wordOf(page)}start of ${wordOf(page)}end`,
    ]);
    keepBook(db, pages);
    for (const _ of settleTexts(db, TOKENIZER_1));

    const found = pages.slice(1).map((_, page) =>
      matchingPages(db, "/zotero.sqlite", {
        match: `"${wordOf(page)}end ${wordOf(page + 1)}start"`,
        attachmentIDs: null,
      }).map(({ pageIndex }) => pageIndex),
    );
    expect(found).toEqual(pages.slice(1).map((_, page) => [page]));
  });
});
