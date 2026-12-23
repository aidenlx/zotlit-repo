import type { ZoteroDatabase, ZoteroWriteDatabase } from "#client/database.ts";
import type { CitableItem } from "#queries/citable-items.ts";

import { djb2a } from "@zotlit/protocol";

import { arxivOf, doiOf, plain } from "./cited-work.ts";
import {
  CitationDictionary,
  citationsIn,
  MATCHER_VERSION,
} from "./match-citations.ts";
import { pagesOfPart } from "./page-read.ts";
import { PAGE_RULES_VERSION, pageBody } from "./page-text.ts";
import { citableHash } from "./sql/citableHash.sql";
import { citableHashes } from "./sql/citableHashes.sql";
import { expireMatches } from "./sql/expireMatches.sql";
import { expireMatchesByWords } from "./sql/expireMatchesByWords.sql";
import { expireMatchesOfItem } from "./sql/expireMatchesOfItem.sql";
import { forgetCitableItems } from "./sql/forgetCitableItems.sql";
import { forgetCitations } from "./sql/forgetCitations.sql";
import { indexedFiles } from "./sql/indexedFiles.sql";
import { keepMatch } from "./sql/keepMatch.sql";
import { writeCitableItems } from "./sql/writeCitableItems.sql";
import { writeCitations } from "./sql/writeCitations.sql";
import { inOneWrite } from "./store.ts";
import { wordsOfUntitled } from "./untitled-reference.ts";

import { RECORD_VERSION } from "#pdf-record/index.ts";
import { getCitableItems, getPapersOfPdfs } from "#queries/citable-items.ts";

/** What the matcher uses of one state of a library. */
export interface CitableLibrary {
  readonly items: ReadonlyMap<number, CitableItem>;
  readonly hashes: ReadonlyMap<number, number>;
  readonly hashOfAll: number;
  readonly paperOfPdf: ReadonlyMap<number, number>;
  readonly dictionary: CitationDictionary;
}

interface CitableSource {
  readonly sourceID: string;
  readonly library: CitableLibrary;
}

const READ_STEP_ITEMS = 100;

export function* readCitableLibrary(
  zotero: ZoteroDatabase,
): Generator<void, CitableLibrary> {
  const paperOfPdf = getPapersOfPdfs(zotero);
  const items = new Map<number, CitableItem>();
  const hashes = new Map<number, number>();
  const dictionary = new CitationDictionary();
  let read = READ_STEP_ITEMS;
  for (let after = 0; read === READ_STEP_ITEMS;) {
    yield;
    const step = getCitableItems(zotero, { after, limit: READ_STEP_ITEMS });
    for (const item of step) {
      items.set(item.itemID, item);
      hashes.set(item.itemID, djb2a(JSON.stringify(item)));
      dictionary.add(item);
      after = item.itemID;
    }
    read = step.length;
  }
  const hashOfAll = djb2a(JSON.stringify([...hashes]));
  return { items, hashes, hashOfAll, paperOfPdf, dictionary };
}

const phrase = (words: readonly string[]): string => `"${words.join(" ")}"`;

const wordsOf = (text: string): string[] =>
  plain(text).match(/[\p{L}\p{N}]+/gu) ?? [];

const TITLE_WORDS = 5;
const HYPHENS = /(?<=\p{L})[-‐‑](?=\p{L})/gu;

/** A PDF can lose a hyphen, or have a line number or a page end in a title: one of the parts is still whole. */
const partsOfTitle = (title: string): string[][] => [
  wordsOf(title).slice(0, TITLE_WORDS),
  wordsOf(title.replaceAll(HYPHENS, "")).slice(0, TITLE_WORDS),
  wordsOf(title).slice(-TITLE_WORDS),
];

/** A page query that finds each page that can cite the item. Null: no page can. */
function wordsOfReference(item: CitableItem): string | null {
  const doi = wordsOf(doiOf(item).split("/").slice(1).join(" "));
  const arxiv = wordsOf(arxivOf(item));
  const queries = [...partsOfTitle(item.fields.title ?? ""), doi, arxiv]
    .filter((words) => words.length > 0)
    .map(phrase);
  const untitled = wordsOfUntitled(item);
  if (untitled !== null) {
    const author = wordsOf(untitled.author);
    const others = untitled.others
      .map(wordsOf)
      .filter(({ length }) => length > 0);
    if (author.length > 0 && others.length > 0)
      queries.push(
        `(${phrase(author)} AND (${others.map(phrase).join(" OR ")}))`,
      );
  }
  return queries.length === 0 ? null : queries.join(" OR ");
}

/** The hash of all items has the ID 0, which no Zotero item has. */
const ALL_ITEMS = 0;

const heldHashOfAll = (
  db: ZoteroDatabase,
  sourceID: string,
): number | undefined =>
  db.get(citableHash({ sourceID, itemID: ALL_ITEMS }))?.hash;

/** The new, changed and deleted items. */
function changedItems(
  db: ZoteroDatabase,
  { sourceID, library: { hashes } }: CitableSource,
): number[] {
  const held = new Map(
    db
      .all(citableHashes({ sourceID }))
      .map(({ itemID, hash }) => [itemID, hash]),
  );
  return [
    ...[...hashes].flatMap(([itemID, hash]) =>
      held.get(itemID) === hash ? [] : [itemID],
    ),
    ...held.keys().filter((itemID) => !hashes.has(itemID)),
  ];
}

/** With the marks of these items in one transaction. Without the hash of all items, no window keeps a match. */
function keepHashes(
  tx: ZoteroDatabase,
  { sourceID, library: { hashes } }: CitableSource,
  itemIDs: readonly number[],
): void {
  tx.run(
    forgetCitableItems({
      sourceID,
      itemIDs: JSON.stringify([ALL_ITEMS, ...itemIDs]),
    }),
  );
  const rows = itemIDs.flatMap((itemID) => {
    const hash = hashes.get(itemID);
    return hash === undefined ? [] : [[itemID, hash]];
  });
  tx.run(writeCitableItems({ sourceID, rows: JSON.stringify(rows) }));
}

/** For more changed items than this, a new match of all PDFs costs less than a page search for each. */
const SEARCHED_ITEMS = 100;
const WRITE_STEP_ITEMS = 1000;

/** A text whose pages are all in the index. */
const INDEXED = { version: RECORD_VERSION, rules: PAGE_RULES_VERSION };

/** Marks each PDF whose citations can change with the items. False when another window writes the items of another state of the library. */
function* followItems(
  db: ZoteroWriteDatabase,
  source: CitableSource,
): Generator<void, boolean> {
  const { sourceID, library } = source;
  if (heldHashOfAll(db, sourceID) === library.hashOfAll) return true;
  yield;
  const changed = changedItems(db, source);
  if (changed.length > SEARCHED_ITEMS)
    for (let from = 0; from < changed.length; from += WRITE_STEP_ITEMS) {
      yield;
      inOneWrite(db, (tx) => {
        tx.run(expireMatches({ sourceID }));
        const step = changed.slice(from, from + WRITE_STEP_ITEMS);
        keepHashes(tx, source, step);
      });
    }
  else
    for (const itemID of changed) {
      yield;
      const item = library.items.get(itemID);
      const match = item === undefined ? null : wordsOfReference(item);
      inOneWrite(db, (tx) => {
        tx.run(expireMatchesOfItem({ sourceID, itemID }));
        if (match !== null)
          tx.run(expireMatchesByWords({ sourceID, match, ...INDEXED }));
        keepHashes(tx, source, [itemID]);
      });
    }
  yield;
  return inOneWrite(db, (tx) => {
    if (changedItems(tx, source).length > 0) return false;
    const rows = [[ALL_ITEMS, library.hashOfAll]];
    tx.run(writeCitableItems({ sourceID, rows: JSON.stringify(rows) }));
    return true;
  });
}

/** Both versions only go up, so their sum does too. */
const MATCH_VERSION = MATCHER_VERSION + PAGE_RULES_VERSION;

interface UnmatchedText {
  readonly textID: number;
  readonly pageCount: number;
  /** A text can be the PDF of several items: two copies of one paper, or each chapter of a book. */
  readonly paperIDs: readonly number[];
}

function unmatchedTexts(
  db: ZoteroDatabase,
  { sourceID, library: { paperOfPdf } }: CitableSource,
): UnmatchedText[] {
  const files = db.all(indexedFiles({ sourceID, ...INDEXED }));
  return [...Map.groupBy(files, ({ textID }) => textID)].flatMap(
    ([textID, same]) => {
      const papers = same.flatMap(({ itemID }) => paperOfPdf.get(itemID) ?? []);
      const paperIDs = [...new Set(papers)].toSorted((a, b) => a - b);
      const list = JSON.stringify(paperIDs);
      const isMatched = same.every(
        ({ matched, papers }) =>
          matched > MATCH_VERSION ||
          (matched === MATCH_VERSION && papers === list),
      );
      return isMatched
        ? []
        : [{ textID, pageCount: same[0]!.pageCount, paperIDs }];
    },
  );
}

function* bodiesOf(
  db: ZoteroDatabase,
  { textID, pageCount }: UnmatchedText,
  inflate: (data: Uint8Array) => string,
): Generator<void, string[]> {
  const bodies: string[] = [];
  while (bodies.length < pageCount) {
    yield;
    const part = { first: bodies.length, end: pageCount, inflate };
    const pages = pagesOfPart(db, { textID }, part);
    // Another window deleted the text.
    if (pages.length === 0) break;
    bodies.push(...pages.map(({ page, lines }) => pageBody(page, lines)));
  }
  return bodies;
}

/**
 * Brings the citations of the source up to date with its library and its texts.
 * Each step is one transaction. A stop leaves the PDF marked, and the next run
 * goes on with it. When another window brings a newer state of the library, that
 * window goes on.
 */
export function* settleCitations(
  db: ZoteroWriteDatabase,
  source: CitableSource,
  inflate: (data: Uint8Array) => string,
): Generator<void, void> {
  const { sourceID, library } = source;
  if (!(yield* followItems(db, source))) return;
  yield;
  for (const text of unmatchedTexts(db, source)) {
    const { textID, paperIDs } = text;
    const bodies = yield* bodiesOf(db, text, inflate);
    yield;
    const citations = yield* citationsIn(library.dictionary, bodies, paperIDs);
    yield;
    const isCurrent = inOneWrite(db, (tx) => {
      if (heldHashOfAll(tx, sourceID) !== library.hashOfAll) return false;
      const files = tx.all(
        keepMatch({
          sourceID,
          textID,
          matched: MATCH_VERSION,
          papers: JSON.stringify(paperIDs),
          ...INDEXED,
        }),
      );
      const itemIDs = JSON.stringify(files.map(({ itemID }) => itemID));
      tx.run(forgetCitations({ sourceID, itemIDs }));
      tx.run(
        writeCitations({
          sourceID,
          itemIDs,
          citations: JSON.stringify(citations),
        }),
      );
      return true;
    });
    if (!isCurrent) return;
    yield;
  }
}
