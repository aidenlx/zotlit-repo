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
  PageMarks,
  PageRow,
  PageScope,
  PdfCounter,
  PdfCounts,
  PdfFileState,
  StoredPdfs,
} from "@zotlit/db/pdf-text";
import {
  insidePages,
  labelFromField,
  matchingPages,
  pageMarks,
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

interface PaperPage extends PageRow {
  readonly parentItemID: number;
}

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
  readonly reading: () => PdfReading;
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
}: PdfTextsHost) {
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
    // Before the rows: a text that is indexed between the two reads must not make short rows look complete.
    const counts = yield* onStore(held, () => {
      const state = reading();
      return typeof state === "object"
        ? held.counts.listed(sourceID, state)
        : held.counts.stored(sourceID);
    });
    const scope: PageScope = {
      attachmentIDs: files,
      pagesOfFile: request.otherMatchesShown,
    };
    const rowsOf = Effect.fnUntraced(function* (
      search: (db: ZoteroDatabase) => readonly PageRow[],
    ) {
      const rows = yield* onStore(held, search);
      const attachments = [
        ...new Map(rows.map((row) => [row.itemID, row])).values(),
      ];
      const papers = yield* read(client, (c) =>
        getPapersOfHits(c, { attachments, libraryIDs, hit }),
      );
      return rows.flatMap((row): PaperPage[] => {
        const parentItemID = papers.get(row.itemID);
        return parentItemID === undefined ? [] : [{ ...row, parentItemID }];
      });
    });
    const strict = pageHits(
      query === null
        ? []
        : yield* rowsOf((db) =>
            matchingPages(db, sourceID, {
              ...scope,
              match: unitMatch(query),
            }),
          ),
    );
    const room =
      UNIT_WINDOW - strict.reduce((sum, hit) => sum + matchesOfHit(hit), 0);
    const match = query && insideMatch(query, PAGE_TEXTS);
    const inside =
      match === null || room <= 0
        ? []
        : yield* rowsOf((db) => insidePages(db, sourceID, { ...scope, match }));
    const noRoom = match !== null && (room <= 0 || inside.length > room);
    return {
      hits: [
        ...strict,
        ...pageHits(inside.slice(0, Math.max(room, 0))).map((page) => ({
          ...page,
          inside: true as const,
        })),
      ],
      indexes: [
        {
          index: "pages" as const,
          state: pagesState(counts, reading() === "listing"),
          cut: (query?.cut ?? false) || noRoom,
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
              md5: page.md5,
              end: page.end,
              sentences: page.sentences,
              rest: page.rest,
              leftOut: page.leftOut,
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
    const unread = {
      _tag: "Unread" as const,
      fileMissing:
        typeof state === "object" &&
        state.some((pdf) => pdf.itemID === itemID && pdf.file === "missing"),
    };
    if (held === null) return unread;
    const client = yield* borrow;
    const sourceID = yield* sourceIDOf(client);
    const field = yield* read(client, (c) => getPagesOfPapers(c, [itemID]));
    return yield* onStore(held, (db): PdfTextFacts => {
      const text = storedText(db, sourceID, itemID);
      if (text === null) return unread;
      if (text.unindexed > 0) return { _tag: "Unindexed" };
      const { pageCount, textPages } = text;
      return {
        _tag: "Read",
        pageCount,
        textPages,
        pageLabels: storedLabels(db, text).map((stored, pageIndex) =>
          labelOf({ ...stored, pageIndex, pageCount }, field.get(itemID)),
        ),
      };
    });
  }, Effect.scoped);

  const heldText = Effect.fnUntraced(function* (itemID: number) {
    const held = yield* store;
    if (held === null) return null;
    const client = yield* borrow;
    const sourceID = yield* sourceIDOf(client);
    const text = yield* onStore(held, (db) => storedText(db, sourceID, itemID));
    return text !== null && text.unindexed === 0 ? { held, text } : null;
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
