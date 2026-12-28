import type {
  DbUnavailable,
  PdfPagesRequest,
  PdfTextFacts,
} from "#contract/rpc.ts";
import type { Scope } from "effect";
import { Array as Arr, Effect } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import { getPagesOfPapers, getPapersOfHits, getPdfsOfPapers } from "@zotlit/db";
import type {
  FileOfText,
  LoosePhrase,
  PageMarks,
  PageRow,
  PageScope,
  PdfCounter,
  PdfCounts,
  PdfFileState,
  PhraseParts,
  StoredPdfs,
  StoredText,
} from "@zotlit/db/pdf-text";
import {
  filesOfTexts,
  insidePages,
  labelFromField,
  loosePhrases,
  matchingPages,
  MOST_PAGES_WITH_PARTS,
  pageMarks,
  pagesLikePhrase,
  pagesWithPhrase,
  storedLabels,
  storedOutline,
  storedText,
  viewsOfPart,
} from "@zotlit/db/pdf-text";
import type { UnitQuery } from "@zotlit/db/search";
import {
  insideMatch,
  PAGE_TEXTS,
  unitMatch,
  unitQuery,
  unitTermText,
  unitTokens,
} from "@zotlit/db/search";
import { TEXT_START, textLengths, UNIT_WINDOW } from "@zotlit/db/search/limits";
import type {
  MarksRequest,
  SearchHit,
  SearchIndexState,
  SearchRequest,
  UnitMarks,
} from "@zotlit/item-query";
import { foundNothing, matchesOfHit } from "@zotlit/item-query";
import type { LogicalPage } from "@zotlit/shared/document-view";

import type { Connection } from "./connection.ts";
import { read, toDbUnavailable } from "./connection.ts";
import { NO_PAGE_MARKS } from "./pdf-texts.ts";
import { indexFailed } from "./unit-search.ts";

const MARK_PAGES_PER_TURN = 20;
const CHECKED_PAGES = 8;
const PAPER_PAGES_PER_TURN = 100;

type PaperFile<Row> = Row & { readonly parentItemID: number };
type PaperPage = PaperFile<PageRow>;
type UncountedPage = Omit<PaperPage, "matchingPageCount">;

function pageHits(pages: readonly PaperPage[]): SearchHit[] {
  const ofFile = Map.groupBy(pages, ({ itemID }) => itemID);
  return pages.map(({ matchingPageCount, ...page }) => {
    const listed = ofFile.get(page.itemID)!;
    const unlisted =
      page.pageIndex === listed[0]!.pageIndex
        ? matchingPageCount - listed.length
        : 0;
    return {
      kind: "page",
      ...page,
      attachmentID: page.itemID,
      ...(unlisted > 0 && { unlisted }),
    };
  });
}

const matchesIn = (hits: readonly SearchHit[]) =>
  hits.reduce((sum, hit) => sum + matchesOfHit(hit), 0);

const placeOf = ({ itemID, pageIndex }: UncountedPage) =>
  `${itemID} ${pageIndex}`;

function countedPages(
  pages: readonly UncountedPage[],
  {
    without,
    ofFile = Number.MAX_SAFE_INTEGER,
  }: {
    readonly without: readonly UncountedPage[];
    readonly ofFile: number | undefined;
  },
): PaperPage[] {
  const places = new Map(pages.map((page) => [placeOf(page), page]));
  for (const page of without) places.delete(placeOf(page));
  return Map.groupBy(places.values(), ({ itemID }) => itemID)
    .values()
    .flatMap((listed) =>
      listed
        .slice(0, ofFile)
        .map((page) => ({ ...page, matchingPageCount: listed.length })),
    )
    .toArray();
}

/** "listing": the reading does not know the state of each file yet. */
export type PdfReading = "none" | "listing" | readonly PdfFileState[];

function pagesState(
  {
    searchable,
    unindexed,
    noText = 0,
    unread = 0,
  }: StoredPdfs & Partial<PdfCounts>,
  updating: boolean,
): SearchIndexState {
  const done = searchable + noText;
  const total = done + unindexed + unread;
  return done < total
    ? { _tag: "Building", done, total }
    : { _tag: "Ready", updating };
}

export const labelOf = (
  {
    printed,
    fallback,
    pageIndex,
    pageCount,
  }: Pick<PageMarks, "printed" | "fallback" | "pageCount"> & {
    readonly pageIndex: number;
  },
  field: string | undefined,
): string | null =>
  printed ??
  (field === undefined
    ? null
    : labelFromField(field, { pageIndex, pageCount })) ??
  fallback;

export interface OpenPdfTexts {
  readonly db: ZoteroDatabase;
  readonly counts: PdfCounter;
}

export interface PdfTextsHost {
  readonly borrow: Connection["Service"]["borrow"];
  readonly store: Effect.Effect<OpenPdfTexts | null, DbUnavailable>;
  readonly sourceIDOf: (
    client: ZoteroDatabase,
  ) => Effect.Effect<string, DbUnavailable>;
  readonly inflate: (data: Uint8Array) => string;
  /** "elsewhere": this host reads no PDF, and gets each text from another one. */
  readonly reading: () => PdfReading | "elsewhere";
  readonly itemsWithChangedFile?: (
    client: ZoteroDatabase,
    files: readonly FileOfText[],
  ) => Effect.Effect<ReadonlySet<number>, DbUnavailable>;
}

export const onStore = <Db, A>(
  { db }: { readonly db: Db },
  use: (db: Db) => A,
): Effect.Effect<A, DbUnavailable> =>
  Effect.andThen(
    Effect.yieldNow,
    Effect.try({ try: () => use(db), catch: toDbUnavailable }),
  );

export function makePdfTextsCore({
  borrow,
  store,
  sourceIDOf,
  inflate,
  reading,
  itemsWithChangedFile,
}: PdfTextsHost) {
  const isChanged = (client: ZoteroDatabase, file: FileOfText) =>
    itemsWithChangedFile === undefined
      ? Effect.succeed(false)
      : Effect.map(
          itemsWithChangedFile(client, [file]),
          ({ size }) => size > 0,
        );

  const queryOf = Effect.fnUntraced(function* (
    held: OpenPdfTexts,
    terms: SearchRequest["terms"],
  ): Effect.fn.Return<UnitQuery | null, DbUnavailable> {
    const tokens = yield* onStore(held, (db) =>
      unitTokens(db, terms.flat().map(unitTermText)),
    );
    return unitQuery(terms, tokens, { lengths: textLengths() });
  });

  const readBefore = ({ searchable, unindexed }: StoredPdfs) =>
    reading() === "none" ? { pdfsReadBefore: searchable + unindexed } : {};

  const find = Effect.fnUntraced(function* (request: SearchRequest) {
    const held = yield* store;
    const { kinds, within, libraryIDs, hit } = request;
    if (held === null) {
      const nothing = foundNothing(kinds, {
        _tag: "Unavailable",
        reason: "index",
      });
      return {
        ...nothing,
        indexes: nothing.indexes.map((coverage) => ({
          ...coverage,
          ...readBefore({ searchable: 0, unindexed: 0 }),
        })),
      };
    }
    const query = yield* queryOf(held, request.terms);
    const client = yield* borrow;
    const sourceID = yield* sourceIDOf(client);
    const files =
      within === undefined
        ? null
        : yield* read(client, (c) =>
            getPdfsOfPapers(c, within).map(({ itemID }) => itemID),
          );
    const changed =
      itemsWithChangedFile === undefined
        ? new Set<number>()
        : yield* Effect.flatMap(
            onStore(held, (db) => filesOfTexts(db, sourceID)),
            (stored) => itemsWithChangedFile(client, stored),
          );
    // Before the rows: a text that is indexed between the two reads must not make short rows look complete.
    const counts = yield* onStore(held, () => {
      const state = reading();
      return typeof state === "object"
        ? held.counts.listed(sourceID, state)
        : held.counts.stored(sourceID, changed);
    });
    const scope: PageScope = {
      attachmentIDs: files,
      pagesOfFile: request.otherMatchesShown,
    };
    const ofPapers = Effect.fnUntraced(function* <
      Row extends Omit<PageRow, "matchingPageCount">,
    >(rows: readonly Row[]) {
      const attachments = [
        ...new Map(rows.map((row) => [row.itemID, row])).values(),
      ];
      const papers = yield* read(client, (c) =>
        getPapersOfHits(c, { attachments, libraryIDs, hit }),
      );
      return rows.flatMap((row): PaperFile<Row>[] => {
        const parentItemID = papers.get(row.itemID);
        return parentItemID === undefined || changed.has(row.itemID)
          ? []
          : [{ ...row, parentItemID }];
      });
    });
    const rowsOf = <Row extends Omit<PageRow, "matchingPageCount">>(
      search: (db: ZoteroDatabase) => readonly Row[],
    ) => Effect.flatMap(onStore(held, search), (rows) => ofPapers(rows));
    const pagesOf = Effect.fnUntraced(function* (query: UnitQuery) {
      const rows = yield* onStore(held, (db) =>
        matchingPages(db, sourceID, { ...scope, match: unitMatch(query) }),
      );
      const { most } = request;
      if (most === undefined)
        return yield* Effect.map(ofPapers(rows), (pages) => pageHits(pages));
      let pages: PaperPage[] = [];
      let hits: SearchHit[] = [];
      for (const turn of Arr.chunksOf(rows, PAPER_PAGES_PER_TURN)) {
        const found = yield* ofPapers(turn);
        pages = pages.concat(found);
        hits = pageHits(pages);
        if (hits.length >= most && matchesIn(hits) >= UNIT_WINDOW) break;
      }
      return hits;
    });
    const strict = query === null ? [] : yield* pagesOf(query);
    const room = UNIT_WINDOW - matchesIn(strict);
    const match = query && insideMatch(query, PAGE_TEXTS);
    const inside =
      match === null || room <= 0
        ? []
        : yield* rowsOf((db) => insidePages(db, sourceID, { ...scope, match }));
    const known = strict.length + inside.length > 0;
    const like: UncountedPage[] = [];
    let unchecked = false;
    const readLike = Effect.fnUntraced(function* (
      phrase: LoosePhrase,
      step: PhraseParts,
    ) {
      const rows = yield* onStore(held, (db) =>
        pagesLikePhrase(db, sourceID, {
          phrase,
          step,
          known: known ? unitMatch(query!) : null,
          attachmentIDs: files,
          libraryIDs,
        }),
      );
      const pages = yield* ofPapers(rows);
      const found = yield* onStore(held, (db) =>
        pagesWithPhrase(db, sourceID, {
          pages: pages.slice(0, CHECKED_PAGES),
          phrase,
          inflate,
        }),
      );
      like.push(...found);
      unchecked ||=
        pages.length > CHECKED_PAGES || rows.length === MOST_PAGES_WITH_PARTS;
      return found.length > 0;
    });
    for (const phrase of query === null ? [] : loosePhrases(query)) {
      const isAsTyped =
        known &&
        (phrase.alone === null || (yield* pagesOf(phrase.alone)).length > 0);
      if (isAsTyped) continue;
      for (const step of phrase.steps) if (yield* readLike(phrase, step)) break;
    }
    const noRoom = match !== null && (room <= 0 || inside.length > room);
    return {
      hits: [
        ...strict,
        ...pageHits(
          countedPages(like, { without: inside, ofFile: scope.pagesOfFile }),
        ),
        ...pageHits(inside.slice(0, Math.max(room, 0))).map((page) => ({
          ...page,
          inside: true as const,
        })),
      ],
      indexes: [
        {
          index: "pages" as const,
          state: pagesState(counts, reading() === "listing"),
          cut: (query?.cut ?? false) || noRoom || unchecked,
          ...(query?.longPhrase && { longPhrase: true as const }),
          ...(query?.droppedTerms && { droppedTerms: true as const }),
          ...(query?.hasShortWord && { wordStartLetters: TEXT_START }),
          ...readBefore(counts),
        },
      ],
      next: null,
    };
  }, Effect.scoped);

  const marks = Effect.fnUntraced(function* ({ terms, units }: MarksRequest) {
    const held = yield* store;
    const query = held && (yield* queryOf(held, terms));
    if (held === null || query === null) return units.map(() => NO_PAGE_MARKS);
    const client = yield* borrow;
    const sourceID = yield* sourceIDOf(client);
    const fields = yield* read(client, (c) =>
      getPagesOfPapers(
        c,
        units.map(({ itemID }) => itemID),
      ),
    );
    const turns = yield* Effect.forEach(
      Arr.chunksOf(units, MARK_PAGES_PER_TURN),
      (turn) =>
        onStore(held, (db) =>
          pageMarks(db, sourceID, {
            pages: turn.map(({ itemID, pageIndex = 0 }) => ({
              itemID,
              pageIndex,
            })),
            query,
            inflate,
          }),
        ),
      { concurrency: 1 },
    );
    const found = turns.flat();
    return units.map(({ itemID, pageIndex = 0 }, at): UnitMarks => {
      const page = found[at];
      return page
        ? {
            pageLabel: labelOf({ ...page, pageIndex }, fields.get(itemID)),
            page: {
              quality: page.quality,
              md5: page.md5,
              end: page.end,
              sentences: page.sentences,
              rest: page.rest,
              leftOut: page.leftOut,
              nearbyKey: page.nearbyKey,
            },
            fields: [{ field: "page", text: page.text, ranges: page.ranges }],
          }
        : NO_PAGE_MARKS;
    });
  }, Effect.scoped);

  const facts = Effect.fnUntraced(function* (
    itemID: number,
  ): Effect.fn.Return<PdfTextFacts, DbUnavailable, Scope.Scope> {
    const held = yield* store;
    const state = reading();
    const isMissing =
      typeof state === "object" &&
      state.some((pdf) => pdf.itemID === itemID && pdf.file === "missing");
    const unread = {
      _tag: "Unread" as const,
      file: isMissing ? ("missing" as const) : ("unread" as const),
    };
    if (held === null) return unread;
    const client = yield* borrow;
    const sourceID = yield* sourceIDOf(client);
    const field = yield* read(client, (c) => getPagesOfPapers(c, [itemID]));
    const { text, found } = yield* onStore(
      held,
      (db): { text: StoredText | null; found: PdfTextFacts } => {
        const text = storedText(db, sourceID, itemID);
        if (text === null) return { text, found: unread };
        if (text.unindexed > 0) return { text, found: { _tag: "Unindexed" } };
        const { pageCount, textPages } = text;
        const pageLabels = storedLabels(db, text).map((stored, pageIndex) =>
          labelOf({ ...stored, pageIndex, pageCount }, field.get(itemID)),
        );
        return {
          text,
          found: { _tag: "Read", pageCount, textPages, pageLabels },
        };
      },
    );
    return text !== null && (yield* isChanged(client, text))
      ? { _tag: "Unread", file: "changed" }
      : found;
  }, Effect.scoped);

  const heldText = Effect.fnUntraced(function* (itemID: number) {
    const held = yield* store;
    if (held === null) return null;
    const client = yield* borrow;
    const sourceID = yield* sourceIDOf(client);
    const text = yield* onStore(held, (db) => storedText(db, sourceID, itemID));
    if (text === null || text.unindexed > 0) return null;
    return (yield* isChanged(client, text)) ? null : { held, text };
  }, Effect.scoped);

  const outline = Effect.fnUntraced(function* (itemID: number) {
    const found = yield* heldText(itemID);
    if (found === null) return [];
    return yield* onStore(found.held, (db) =>
      storedOutline(db, found.text, inflate),
    );
  });

  const pagesOf = Effect.fnUntraced(function* ({
    itemID,
    first,
    end,
    maxCharacters,
    withRunIn,
  }: PdfPagesRequest) {
    const pages: LogicalPage[] = [];
    const found = yield* heldText(itemID);
    if (found === null) return pages;
    const { held, text } = found;
    let length = 0;
    while (first + pages.length < end && length < maxCharacters) {
      const more = yield* onStore(held, (db) =>
        viewsOfPart(db, text, {
          first: first + pages.length,
          end,
          inflate,
          withRunIn: withRunIn && pages.length === 0,
        }),
      );
      if (more.length === 0) break;
      pages.push(...more);
      for (const { blocks } of more)
        for (const block of blocks) length += block.text.length;
    }
    return pages;
  });

  return {
    find: Effect.fn("PdfTexts.find")((request: SearchRequest) =>
      find(request).pipe(Effect.catch(indexFailed(request.kinds))),
    ),
    marks: Effect.fn("PdfTexts.marks")((request: MarksRequest) =>
      marks(request).pipe(
        Effect.orElseSucceed(() => request.units.map(() => NO_PAGE_MARKS)),
      ),
    ),
    facts,
    heldText,
    outline: Effect.fn("PdfTexts.outline")(outline),
    pages: Effect.fn("PdfTexts.pages")(pagesOf),
  };
}
