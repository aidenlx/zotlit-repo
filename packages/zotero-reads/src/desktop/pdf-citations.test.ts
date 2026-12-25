import type { SeededWork } from "#__fixtures__/in-process.ts";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { printedRecord } from "@zotlit/db/__fixtures__/pdf-page";
import { connectClient } from "@zotlit/db/client/node";
import { encodeRecord } from "@zotlit/db/pdf-record";
import type { CitableLibrary } from "@zotlit/db/pdf-text";
import {
  deletePdfTexts,
  keepPdfText,
  openPdfTextStore,
  readCitableLibrary,
  settleCitations,
  settleTexts,
  syncAttachments,
} from "@zotlit/db/pdf-text";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { seedWorksSql } from "#__fixtures__/in-process.ts";

const TOKENIZER = hostLibrary();
const TITLES = [
  "A short study of the rivers",
  "A short study of the lakes",
  "A short study of the glaciers",
  "A short study of the deserts",
  "The uptake of CO<sub>2</sub> by <i>Quercus</i>",
  "プラスチックごみの調査と沿岸の生物への影響についての長期にわたる研究",
];
const NAMES = ["Marsh", "Holt", "Lind"];

type Work = Pick<SeededWork, "title" | "date" | "creators">;
/** A short title, so that a hit also needs its author and its year. */
const WORKS: readonly Work[] = TITLES.flatMap((title) =>
  NAMES.map((name, at) => ({
    title,
    date: String(2010 + 3 * at),
    creators: [["Ada", name]] as const,
  })),
);
const reference = ({ title, date, creators }: Work) =>
  `${creators![0]![1]} A. ${title!.replaceAll(/<[^>]+>/gu, "")}. ${date}.`;

/** A title with no spaces goes over a page end. */
function pagesOf(work: Work): string[] {
  const text = reference(work);
  const middle = text.indexOf("影響");
  return middle < 0 ? [text] : [text.slice(0, middle), text.slice(middle)];
}

/** How many of each 9 works a text cites. */
const CITED = 4;
/** Reading 1 is the text that the next version of the extraction gives for the same bytes. */
const TEXTS = Array.from({ length: 4 }, (_, text) => ({
  md5: `text-${text}`,
  readings: [0, 1]
    .map((reading) =>
      printedRecord(
        WORKS.filter(
          (_, work) => (work * 7 + text * 5 + reading * 3) % 9 < CITED,
        ).flatMap((work) => pagesOf(work).map((page) => [page])),
      ),
    )
    .map((record) => ({
      parts: encodeRecord(record).map((part) => Buffer.from(part)),
      pageCount: record.pages.length,
      textPages: record.pages.length,
    })),
}));

interface Pdf {
  readonly paperID: number;
  readonly text: number;
}
interface Source {
  readonly sourceID: string;
  readonly items: Map<number, number>;
  readonly pdfs: Map<number, Pdf>;
  staleLibrary: CitableLibrary | null;
}

function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % below;
  };
}

function finish<A>(steps: Generator<void, A>): A {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

function openStore() {
  const sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  loadSearchTokenizer(sqlite, TOKENIZER!);
  const db = connectClient(sqlite);
  openPdfTextStore(db, 1);
  return { db, [Symbol.dispose]: () => sqlite.close() };
}

function libraryOf({ items, pdfs }: Source): CitableLibrary {
  using sqlite = new DatabaseSync(":memory:");
  createFixtureSchema(sqlite);
  sqlite.exec(
    seedWorksSql(
      [...items].map(([itemID, work]) => ({
        itemID,
        key: `ITEM${itemID}`,
        ...WORKS[work],
      })),
      [...pdfs].map(([itemID, { paperID }]) => ({
        itemID,
        key: `PDF${itemID}`,
        parentItemID: paperID,
        path: "storage:a.pdf",
        linkMode: 0,
      })),
    ),
  );
  sqlite.exec("update itemAttachments set contentType = 'application/pdf'");
  return finish(readCitableLibrary(connectClient(sqlite)));
}

const asText = (part: Uint8Array) => Buffer.from(part).toString();

const attachmentOf = (itemID: number) => ({
  itemID,
  libraryID: 1,
  key: `PDF${itemID}`,
});

function keepPdf(
  db: ZoteroWriteDatabase,
  { sourceID, pdfs }: Source,
  { itemID, readings }: { itemID: number; readings: readonly number[] },
) {
  const { text } = pdfs.get(itemID)!;
  const { md5, readings: held } = TEXTS[text]!;
  keepPdfText(
    db,
    { ...attachmentOf(itemID), sourceID, size: 1, modifiedMs: 1, md5 },
    held[readings[text]!]!,
  );
}

function readPdfs(
  db: ZoteroWriteDatabase,
  source: Source,
  readings: readonly number[],
) {
  const { sourceID, pdfs } = source;
  const attachments = [...pdfs.keys()].map(attachmentOf);
  const held = syncAttachments(db, { sourceID, nowMs: 1 }, attachments);
  for (const [at, { itemID }] of attachments.entries())
    if (held[at] === null) keepPdf(db, source, { itemID, readings });
}

function settle(
  db: ZoteroWriteDatabase,
  sources: readonly Source[],
  readings: readonly number[],
) {
  for (const source of sources) readPdfs(db, source, readings);
  finish(settleTexts(db, { tokenizer: 1, inflate: asText }));
  for (const source of sources)
    finish(
      settleCitations(
        db,
        { sourceID: source.sourceID, library: libraryOf(source) },
        asText,
      ),
    );
}

const rowsOf = (db: ZoteroWriteDatabase) =>
  db.all("select * from pdfCitation order by sourceID, itemID, citedItemID");

const pick = <A>(below: (count: number) => number, all: Iterable<A>) => {
  const list = [...all];
  return list.length === 0 ? undefined : list[below(list.length)];
};

const ACTIONS: Record<
  string,
  (world: {
    readonly db: ZoteroWriteDatabase;
    readonly source: Source;
    readonly readings: number[];
    readonly below: (count: number) => number;
  }) => void
> = {
  "a new item": ({ source: { items }, below }) =>
    items.set(1 + below(12), below(WORKS.length)),
  "changed items": ({ source: { items }, below }) => {
    for (const itemID of items.keys())
      if (below(2) === 0) items.set(itemID, below(WORKS.length));
  },
  "a deleted item": ({ source: { items, pdfs }, below }) => {
    const itemID = pick(below, items.keys());
    items.delete(itemID!);
    for (const [pdf, { paperID }] of pdfs)
      if (paperID === itemID) pdfs.delete(pdf);
  },
  "a new or replaced PDF": ({ db, source, readings, below }) => {
    const paperID = pick(below, source.items.keys());
    if (paperID === undefined) return;
    const itemID = 101 + below(6);
    source.pdfs.set(itemID, { paperID, text: below(TEXTS.length) });
    keepPdf(db, source, { itemID, readings });
  },
  "a deleted PDF": ({ source: { pdfs }, below }) => {
    pdfs.delete(pick(below, pdfs.keys())!);
  },
  "a moved PDF": ({ source: { items, pdfs }, below }) => {
    const itemID = pick(below, pdfs.keys());
    const paperID = pick(below, items.keys());
    if (itemID !== undefined && paperID !== undefined)
      pdfs.set(itemID, { ...pdfs.get(itemID)!, paperID });
  },
  '"Delete text"': ({ db }) => deletePdfTexts(db),
  "a new version of the matcher": ({ db }) => {
    db.run("update pdfFile set matched = matched - 1 where matched > 0");
    db.run("update pdfCitation set via = 'doi'");
  },
  "a new version of the tokenizer": ({ db }) => {
    const { value } = db.get<{ value: number }>(
      "select value from pdfTextMeta where key = 'tokenizer'",
    )!;
    openPdfTextStore(db, value + 1);
  },
  "a new version of the extraction": ({ db, readings, below }) => {
    for (const text of readings.keys()) readings[text] = below(2);
    db.run("update pdfText set version = version - 1");
  },
};

/** One window can go far ahead of another. */
function* interleave(
  windows: readonly Generator<void, void>[],
  below: (count: number) => number,
): Generator<void, void> {
  const open = new Set(windows);
  while (open.size > 0) {
    const next = pick(below, open)!;
    for (let steps = below(60); steps >= 0 && open.has(next); steps--) {
      if (next.next().done) open.delete(next);
      yield;
    }
  }
}

const SETUP_ACTIONS = 14;
const ACTIONS_OF_A_ROUND = 4;

function* runSequence(seed: number) {
  const below = random(seed);
  const readings = TEXTS.map(() => 0);
  const sources: Source[] = ["/one.sqlite", "/two.sqlite"].map((sourceID) => ({
    sourceID,
    items: new Map(),
    pdfs: new Map(),
    staleLibrary: null,
  }));
  using store = openStore();
  const { db } = store;
  const done: string[] = [];
  const act = (names: readonly string[]) => {
    const source = pick(below, sources)!;
    const name = pick(below, names)!;
    ACTIONS[name]!({ db, source, readings, below });
    done.push(`${source.sourceID}: ${name}`);
    return source;
  };
  for (let action = 0; action < SETUP_ACTIONS; action++)
    act(["a new item", "a new or replaced PDF"]);
  for (let round = 0; round < 4; round++) {
    for (let action = 0; round > 0 && action < ACTIONS_OF_A_ROUND; action++) {
      const source = act(Object.keys(ACTIONS));
      if (below(3) === 0) continue;
      if (below(4) > 0) readPdfs(db, source, readings);
      const { sourceID, staleLibrary } = source;
      const library = libraryOf(source);
      const libraries =
        staleLibrary === null ? [library] : [library, staleLibrary];
      const windows = [
        settleTexts(db, { tokenizer: 1, inflate: asText }),
        ...libraries.map((library) =>
          settleCitations(db, { sourceID, library }, asText),
        ),
      ];
      source.staleLibrary = library;
      let steps = below(2) === 0 ? Number.POSITIVE_INFINITY : below(300);
      for (const _ of interleave(windows, below)) if (--steps <= 0) break;
      done.push(`${windows.length} generators, ${steps} steps left`);
    }
    settle(db, sources, readings);
    using fresh = openStore();
    settle(fresh.db, sources, readings);
    yield { done, rows: rowsOf(db), expected: rowsOf(fresh.db) };
  }
}

describe.skipIf(TOKENIZER === null)("the citations of the PDFs", () => {
  it(
    "are those of a store made from nothing, after each sequence of changes, stops and other windows",
    { timeout: 60_000 },
    () => {
      let rows = 0;
      // Seed 178 is the first that fails without the last comparison in `expireMatchesOfChangedItems`.
      for (let seed = 80; seed <= 180; seed++)
        for (const result of runSequence(seed)) {
          expect(
            result.rows,
            `seed ${seed}\n${result.done.join("\n")}`,
          ).toEqual(result.expected);
          rows += result.expected.length;
        }
      expect(rows).toBeGreaterThan(1000);
    },
  );

  it("are complete after an import of more items than the page search takes", () => {
    const source: Source = {
      sourceID: "/one.sqlite",
      items: new Map([[1, 0]]),
      pdfs: new Map(TEXTS.map((_, text) => [101 + text, { paperID: 1, text }])),
      staleLibrary: null,
    };
    const readings = TEXTS.map(() => 0);
    using store = openStore();
    settle(store.db, [source], readings);
    for (let itemID = 1001; itemID <= 1400; itemID++)
      source.items.set(itemID, itemID % WORKS.length);
    settle(store.db, [source], readings);
    using fresh = openStore();
    settle(fresh.db, [source], readings);
    expect(rowsOf(store.db)).toEqual(rowsOf(fresh.db));
    expect(rowsOf(fresh.db).length).toBeGreaterThan(400);
  });
});
