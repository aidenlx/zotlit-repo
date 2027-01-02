import { Array as Arr, Effect } from "effect";

import {
  ItemQueryDatabase,
  sortOperation,
  sortedQueryPages,
  HYDRATE_CHUNK_SIZE,
  ITEM_ID_WINDOW_SIZE,
  readMaxItemID,
  readStandaloneAttachmentIDs,
  readTopPapersByActivity,
  readTopPapersByDate,
  SCAN_PAGE_SIZE,
} from "@zotlit/db/item-query";
import type {
  ItemQueryReaderError,
  ScanRow,
  SortedQueryPages,
  TopPapers,
  TopPapersPage,
} from "@zotlit/db/item-query";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import { planCandidatePass, runCandidatePass } from "./candidate-pass.ts";
import { compareScalars } from "./collation.ts";
import type { CandidateDataset } from "./dataset.ts";
import type { SortKey } from "./fields.ts";
import type { FilterNode } from "./filter-plan.ts";
import type { Matches } from "./matches.ts";
import { allMatches, firstMatches } from "./matches.ts";
import { newestPapersBound, walkGivesUp } from "./newest-papers.ts";
import type { QuerySources } from "./query-sources.ts";
import type { QueryStop, ItemQueryTimeLimit } from "./query-stop.ts";
import type { QueryConsumer, QuerySummary } from "./query.ts";
import type { Loader } from "./record-loader.ts";
import type {
  GroupValue,
  ItemQuery,
  QueryMetadata,
  QueryRow,
  TargetLibrary,
  SortSpec,
} from "./request.ts";
import { readRowSearches } from "./row-searches.ts";
import type { RowSearch, SearchColumn } from "./search-matches.ts";
import type { SearchSet } from "./search-set.ts";
import { hitsByKind, readSearchBelow } from "./search-set.ts";
import type {
  NewestPapersRequest,
  QuerySearch,
  SearchIndexState,
} from "./search.ts";
import { ItemQuerySearch } from "./search.ts";
import type { Tuning } from "./tuning.ts";
import { ItemQueryTuning } from "./tuning.ts";

interface GroupMatches<S> {
  readonly value: GroupValue;
  count: number;
  readonly matches: Matches<Match<S>>;
}

interface Match<S> {
  readonly scan: S;
  readonly keys: readonly SortKey[];
  readonly library: number;
  readonly group?: GroupValue;
}

type Read<A> = Effect.Effect<A, ItemQueryReaderError, ItemQueryDatabase>;

export interface RowPlace<S> {
  readonly library: TargetLibrary;
  readonly scan: S;
  readonly search: RowSearch | null;
}

export interface DatasetRun<I extends { scan: ScanRow }> {
  readonly scan: Loader<I["scan"], I>;
  readonly projection: Loader<I["scan"], I>;
  readonly matches: (item: I) => boolean;
  readonly project: (item: I, place: RowPlace<I["scan"]>) => QueryRow;
}

export interface QueryRun<I extends { scan: ScanRow }> extends DatasetRun<I> {
  readonly dataset: CandidateDataset;
  readonly betweenRows: QueryStop["betweenRows"];
  readonly sources: QuerySources;
  readonly filter: FilterNode<never> | undefined;
  readonly search: SearchSet | null;
  readonly searchAnswer: QuerySearch | null;
  readonly citations: SearchIndexState | undefined;
  /** The paper of an item, by indexed key: only its first match in the scan is a row. Attachments and annotations have no entry, so each match is a row. Null: each match is a row. */
  readonly paperOf: ReadonlyMap<string, string> | null;
  readonly searchColumns: readonly SearchColumn[];
  readonly otherMatchesShown: number;
  readonly rowsWithPageText: number | undefined;
  readonly query: ItemQuery;
  readonly warnings: QuerySummary["warnings"];
  readonly formulaDiagnostics: QuerySummary["formulaDiagnostics"];
  readonly sort: readonly SortSpec[];
  readonly libraries: readonly TargetLibrary[];
  readonly uses?: Readonly<Record<string, number>>;
  readonly needsExactCount: boolean;
  readonly readScanPage: (page: {
    libraryID: number;
    afterItemID: number;
    size: number;
  }) => Read<readonly I["scan"][]>;
  readonly readUniverseRows: (chunk: {
    libraryID: number;
    itemIDs: readonly number[];
  }) => Read<readonly I["scan"][]>;
  readonly keys: (item: I) => readonly SortKey[];
  readonly groupValues: ((item: I) => readonly GroupValue[]) | null;
}

export function consumeDataset<I extends { scan: ScanRow }, A, E, R>(
  run: QueryRun<I>,
  begin: (summary: QuerySummary) => Effect.Effect<QueryConsumer<A, E, R>, E, R>,
): Effect.Effect<
  A,
  ItemQueryReaderError | ItemQueryTimeLimit | E,
  ItemQueryDatabase | R
> {
  type Spool = SortedQueryPages<Match<I["scan"]>, GroupValue>;
  const consume = (disk?: Spool) =>
    Effect.gen(function* () {
      const { libraries, query } = run;
      const { limit } = query;
      let search = run.search;
      const passed = new Set<number>();
      const walked = new Set<number>();
      const papers = new Set<string>();
      const metadata = (): Omit<
        QueryMetadata,
        "returnedCount" | "truncated"
      > => ({
        query,
        warnings: run.warnings,
        ...(run.citations && { citations: run.citations }),
        ...(run.formulaDiagnostics && {
          formulaDiagnostics: run.formulaDiagnostics,
        }),
        ...(run.searchAnswer && {
          search: search
            ? {
                ...run.searchAnswer,
                indexes: [...search.indexes, ...run.searchAnswer.indexes],
                found: hitsByKind(search, passed),
              }
            : run.searchAnswer,
        }),
      });
      const tuning = yield* ItemQueryTuning;
      const scanPageSize = sizeWithin(tuning.scanPageSize, SCAN_PAGE_SIZE);
      const hydrateChunkSize = sizeWithin(
        tuning.hydrateChunkSize,
        HYDRATE_CHUNK_SIZE,
      );
      const compare = byKeysThenKey<I["scan"]>(run.sort, libraries);
      const retain = () =>
        limit === null
          ? allMatches(compare, sizeWithin(tuning.mergeStepSize, Infinity))
          : firstMatches(limit + 1, compare);
      const matches = retain();
      const groups = new Map<GroupValue, GroupMatches<I["scan"]>>();
      let totalCount = 0;
      const addChunk = function* (library: number, items: readonly I[]) {
        const matching: Match<I["scan"]>[] = [];
        const grouped = new Map<GroupValue, Match<I["scan"]>[]>();
        for (const item of items) {
          if (search && !search.rows.has(item.scan.itemID)) continue;
          const pause = run.betweenRows?.();
          if (pause) yield pause;
          if (!run.matches(item)) continue;
          if (run.paperOf) {
            const key = formatIndexedKey(
              item.scan.key,
              libraries[library]!.groupID,
            );
            const paper = run.paperOf.get(key) ?? key;
            if (papers.has(paper)) continue;
            papers.add(paper);
          }
          if (search) passed.add(item.scan.itemID);
          const keys = run.keys(item);
          totalCount++;
          if (disk) {
            if (run.groupValues) {
              for (const group of run.groupValues(item))
                yield* disk.add({ scan: item.scan, keys, library, group });
            } else yield* disk.add({ scan: item.scan, keys, library });
            continue;
          }
          if (run.groupValues) {
            for (const value of run.groupValues(item)) {
              let group = groups.get(value);
              if (!group) {
                group = { value, count: 0, matches: retain() };
                groups.set(value, group);
              }
              group.count++;
              let chunk = grouped.get(value);
              if (!chunk) {
                chunk = [];
                grouped.set(value, chunk);
              }
              chunk.push({
                scan: item.scan,
                keys,
                library,
              });
            }
          } else matching.push({ scan: item.scan, keys, library });
        }
        if (query.group === undefined) matches.add(matching);
        else
          for (const [value, chunk] of grouped)
            groups.get(value)!.matches.add(chunk);
      };
      const drain = Effect.fnUntraced(function* (
        adding: ReturnType<typeof addChunk>,
      ) {
        const step = disk ? sortOperation : Effect.sync;
        for (;;) {
          const next = yield* step(() => adding.next());
          if (next.done) return;
          yield* next.value ?? Effect.yieldNow;
        }
      });
      const takeChunk = (library: number, chunk: readonly I["scan"][]) =>
        Effect.flatMap(
          run.scan.load(chunk, () => libraries[library]!),
          (items) => drain(addChunk(library, items)),
        );
      const takePage = (library: number, page: readonly I["scan"][]) =>
        Effect.forEach(
          Arr.chunksOf(
            walked.size === 0
              ? page
              : page.filter(({ itemID }) => !walked.has(itemID)),
            run.scan.hydrates ? hydrateChunkSize : scanPageSize,
          ),
          (chunk) => takeChunk(library, chunk),
          { discard: true, concurrency: 1 },
        );
      const takeScanPage = (
        library: number,
        afterItemID: number,
        maxItemID: number,
      ) =>
        Effect.gen(function* () {
          const page = yield* run.readScanPage({
            libraryID: libraries[library]!.libraryID,
            afterItemID,
            size: scanPageSize,
          });
          yield* takePage(library, page);
          if (page.length >= scanPageSize) return page.at(-1)!.itemID;
          const next = afterItemID + ITEM_ID_WINDOW_SIZE;
          return next < maxItemID ? next : null;
        });

      let delivered = 0;
      const deliver = (
        consumer: QueryConsumer<A, E, R>,
        offered: readonly Match<I["scan"]>[],
        groupIndex?: number,
      ) =>
        Effect.gen(function* () {
          const [from, to] = consumer.take?.(offered.length) ?? [
            0,
            offered.length,
          ];
          if (from >= to) return;
          const chunk =
            from === 0 && to === offered.length
              ? offered
              : offered.slice(from, to);
          const items = yield* run.projection.load(
            chunk.map((row) => row.scan),
            (index) => libraries[chunk[index]!.library]!,
          );
          const searches =
            search && run.searchColumns.length > 0
              ? yield* readRowSearches(
                  search,
                  chunk.map((row) => row.scan.itemID),
                  {
                    otherMatchesShown: run.searchColumns.includes("matches")
                      ? run.otherMatchesShown
                      : 0,
                    rowsWithPageText:
                      run.rowsWithPageText === undefined
                        ? chunk.length
                        : run.rowsWithPageText - delivered,
                  },
                )
              : null;
          delivered += chunk.length;
          const rows: QueryRow[] = [];
          for (const [index, { library, scan }] of chunk.entries()) {
            const pause = run.betweenRows?.();
            if (pause) yield* pause;
            const item = items[index]!;
            const read = searches?.[index] ?? null;
            const row = run.project(item, {
              library: libraries[library]!,
              scan,
              search: read,
            });
            rows.push(
              read?.matchCountAtLeast
                ? { ...row, matchCountAtLeast: true }
                : row,
            );
          }
          yield* consumer.write(rows, groupIndex);
        });

      const takeRows = (
        index: number,
        rows: Iterable<number>,
        take: (rows: readonly I["scan"][]) => ReturnType<typeof takePage> = (
          rows,
        ) => takePage(index, rows),
      ) =>
        Effect.gen(function* () {
          const itemIDs = [...rows].sort((a, b) => a - b);
          for (let start = 0; start < itemIDs.length; start += scanPageSize) {
            yield* run
              .readUniverseRows({
                libraryID: libraries[index]!.libraryID,
                itemIDs: itemIDs.slice(start, start + scanPageSize),
              })
              .pipe(Effect.flatMap(take));
          }
        });

      const passOf = (library: TargetLibrary) => ({
        dataset: run.dataset,
        filter: run.filter,
        sources: run.sources,
        library,
        tuning,
      });

      const takeStandalone = Effect.fnUntraced(function* (
        index: number,
        itemIDs: readonly number[],
      ) {
        const before = totalCount;
        yield* takeRows(index, itemIDs);
        for (const itemID of itemIDs) walked.add(itemID);
        return totalCount - before;
      });

      const takeNewestPapers = Effect.fnUntraced(function* (
        field: NewestPapersRequest["field"],
        needed: number,
      ) {
        const port = yield* ItemQuerySearch;
        const plans = yield* Effect.forEach(
          libraries,
          (library) => planCandidatePass(passOf(library)),
          { concurrency: 1 },
        );
        const hasCandidateSet = plans.some((plan) => plan !== null);
        const readLimit = newestPapersBound(needed, hasCandidateSet, tuning);
        const papers =
          port && (yield* port.newestPapers({ field, limit: readLimit }));
        if (papers === null) return "incomplete";
        const readsAllPapers = papers.length < readLimit;
        let standalone = 0;
        for (const [index, { libraryID }] of libraries.entries()) {
          const itemIDs = yield* readStandaloneAttachmentIDs(libraryID);
          standalone += yield* takeStandalone(index, itemIDs);
        }
        let walkedPapers = 0;
        for (const chunk of Arr.chunksOf(papers, hydrateChunkSize)) {
          for (const [index, { libraryID }] of libraries.entries())
            yield* takeRows(
              index,
              chunk.flatMap((paper) =>
                paper.libraryID === libraryID ? [paper.itemID] : [],
              ),
            );
          for (const { itemID } of chunk) walked.add(itemID);
          walkedPapers += chunk.length;
          if (readsAllPapers && walkedPapers === papers.length) break;
          const found = totalCount - standalone;
          if (found >= needed) return "limit-reached";
          if (
            walkGivesUp(
              {
                matches: found,
                walked: walkedPapers,
                needed,
                bound: readLimit,
              },
              tuning,
            )
          )
            return "incomplete";
        }
        return readsAllPapers ? "complete" : "incomplete";
      });

      const takeTopPapers = Effect.fnUntraced(function* (needed: number) {
        const { recentRows } = yield* ItemQueryDatabase;
        const readTop = topPapersReader(run, recentRows, tuning);
        if (!readTop) return "incomplete";
        const top = yield* readTop({
          libraryIDs: libraries.map(({ libraryID }) => libraryID),
          limit: needed,
        });
        let standalone = 0;
        for (const [index, { libraryID }] of libraries.entries())
          standalone += yield* takeStandalone(
            index,
            top.standalone.flatMap((file) =>
              file.libraryID === libraryID ? [file.itemID] : [],
            ),
          );
        const sortKeys = new Map(
          top.rows.map(({ itemID, sortKey }) => [itemID, sortKey]),
        );
        for (const [library, { libraryID }] of libraries.entries())
          yield* takeRows(
            library,
            top.rows.flatMap((paper) =>
              paper.libraryID === libraryID ? [paper.itemID] : [],
            ),
            (rows) =>
              Effect.sync(() =>
                matches.add(
                  rows
                    .filter(({ itemID }) => !walked.has(itemID))
                    .map((scan) => ({
                      scan,
                      keys: [sortKeys.get(scan.itemID)!],
                      library,
                    })),
                ),
              ),
          );
        totalCount = top.totalCount + standalone;
        return "complete";
      });

      let taken: "complete" | "limit-reached" | "incomplete" = "incomplete";
      if (limit !== null) {
        const needed = limit + libraries.length;
        const walk = newestWalkOf(run, tuning);
        if (walk) taken = yield* takeNewestPapers(walk, needed);
        if (taken === "incomplete") taken = yield* takeTopPapers(needed);
      }

      for (const [index, library] of taken === "incomplete"
        ? libraries.entries()
        : []) {
        const { libraryID } = library;
        if (search && !tuning.forceScan) {
          yield* takeRows(index, searchRowsOf(search, libraryID));
          continue;
        }
        const candidates = yield* runCandidatePass(passOf(library));
        if (candidates) {
          yield* takeRows(index, candidates);
        } else {
          const maxItemID = yield* readMaxItemID;
          let afterItemID: number | null = 0;
          do afterItemID = yield* takeScanPage(index, afterItemID, maxItemID);
          while (afterItemID !== null);
        }
      }

      for (
        let turn = 0;
        search?.next &&
        turn < tuning.searchReadsBelow &&
        limit !== null &&
        totalCount <= limit;
        turn++
      ) {
        const below = yield* readSearchBelow(search);
        const rows = below.set.rows;
        const added = Map.groupBy(
          below.added,
          (itemID) => rows.get(itemID)!.libraryID,
        );
        search = below.set;
        for (const [index, { libraryID }] of libraries.entries()) {
          const itemIDs = added.get(libraryID);
          if (itemIDs) yield* takeRows(index, itemIDs);
        }
        for (const itemID of below.added)
          if (!passed.has(itemID)) rows.delete(itemID);
      }

      if (disk) {
        const sorting = disk.sort();
        while (!(yield* sortOperation(() => sorting.next())).done)
          yield* Effect.yieldNow;
        let groupIndex = -1,
          group: GroupValue | undefined,
          count = 0,
          returnedCount = totalCount;
        if (run.groupValues) {
          returnedCount = 0;
          const pages = disk.read();
          for (;;) {
            const next = yield* sortOperation(() => pages.next());
            if (next.done) break;
            yield* sortOperation(() => {
              for (const match of next.value) {
                if (match.group !== group) {
                  if (group !== undefined)
                    disk.putGroup(groupIndex, group, count);
                  group = match.group;
                  groupIndex++;
                  count = 0;
                }
                count++;
                returnedCount++;
              }
            });
          }
          if (group !== undefined) {
            const last = group;
            yield* sortOperation(() => disk.putGroup(groupIndex, last, count));
          }
        }
        const consumer = yield* begin({
          ...metadata(),
          matchedCount: totalCount,
          returnedCount,
          truncated: false,
          ...(run.groupValues && { totalCount, groups: disk.groups }),
        });
        const pages = disk.read();
        group = undefined;
        groupIndex = -1;
        let pending: Match<I["scan"]>[] = [];
        const flush = () =>
          deliver(
            consumer,
            pending,
            group === undefined ? undefined : groupIndex,
          );
        for (;;) {
          const next = yield* sortOperation(() => pages.next());
          if (next.done) break;
          for (const row of next.value) {
            if (row.group !== group || pending.length === hydrateChunkSize) {
              if (pending.length > 0) yield* flush();
              pending = [];
            }
            if (row.group !== group) {
              group = row.group;
              groupIndex++;
            }
            pending.push(row);
          }
        }
        if (pending.length > 0) yield* flush();
        return yield* consumer.end;
      }
      const groupOrder = allMatches<GroupMatches<I["scan"]>>(
        (a, b) => compareGroups(a.value, b.value),
        sizeWithin(tuning.mergeStepSize, Infinity),
      );
      let groupChunk: GroupMatches<I["scan"]>[] = [];
      for (const group of groups.values()) {
        groupChunk.push(group);
        if (groupChunk.length < hydrateChunkSize) continue;
        const chunk = groupChunk;
        yield* Effect.sync(() => groupOrder.add(chunk));
        groupChunk = [];
      }
      yield* Effect.sync(() => groupOrder.add(groupChunk));
      const orderedGroups = yield* groupOrder.ordered;
      const batches: {
        value: GroupValue;
        count: number;
        rows: Match<I["scan"]>[];
      }[] = [];
      for (const group of orderedGroups) {
        const ordered = yield* group.matches.ordered;
        batches.push({
          value: group.value,
          count: group.count,
          rows: limit === null ? ordered : ordered.slice(0, limit),
        });
      }
      const ordered = yield* matches.ordered;
      const truncated = limit !== null && ordered.length > limit;
      const returned = truncated ? ordered.slice(0, limit) : ordered;

      const consumer = yield* begin({
        ...metadata(),
        matchedCount: totalCount,
        ...(taken === "limit-reached" && { matchedAtLeast: true }),
        returnedCount:
          query.group === undefined
            ? returned.length
            : batches.reduce((sum, group) => sum + group.rows.length, 0),
        truncated:
          query.group === undefined
            ? truncated
            : batches.some((group) => group.count > group.rows.length),
        ...(query.group === undefined
          ? {}
          : {
              totalCount,
              groups: batches.map(({ value, count }) => ({ value, count })),
            }),
      });
      const deliveries =
        query.group === undefined ? [{ rows: returned }] : batches;
      for (const [groupIndex, delivery] of deliveries.entries()) {
        const returned = delivery.rows;
        for (
          let start = 0;
          start < returned.length;
          start += hydrateChunkSize
        ) {
          const chunk = returned.slice(start, start + hydrateChunkSize);
          yield* deliver(
            consumer,
            chunk,
            query.group === undefined ? undefined : groupIndex,
          );
        }
      }
      return yield* consumer.end;
    });
  if (run.query.limit !== null) return consume();
  return Effect.gen(function* () {
    const { budgetBytes } = yield* ItemQueryDatabase;
    if (budgetBytes === undefined) return yield* consume();
    const tuning = yield* ItemQueryTuning;
    const compare = byKeysThenKey<I["scan"]>(run.sort, run.libraries);
    return yield* Effect.acquireUseRelease(
      sortedQueryPages<Match<I["scan"]>, GroupValue>({
        budgetBytes,
        mergeStepSize: sizeWithin(tuning.mergeStepSize, Infinity),
        grouped: run.query.group !== undefined,
        compare: (a, b) =>
          a.group !== b.group
            ? compareGroups(a.group!, b.group!)
            : compare(a, b),
      }),
      consume,
      (spool) => Effect.sync(() => spool.close()),
    );
  });
}

function searchRowsOf(search: SearchSet, libraryID: number): number[] {
  const itemIDs: number[] = [];
  for (const [itemID, row] of search.rows)
    if (row.libraryID === libraryID) itemIDs.push(itemID);
  return itemIDs;
}

function compareGroups(a: GroupValue, b: GroupValue) {
  if (a === b) return 0;
  const order = compareScalars(a, b);
  return order !== 0 ? order : String(a) < String(b) ? -1 : 1;
}

function sizeWithin(size: number, limit: number): number {
  return Math.max(1, Math.min(Math.floor(size), limit));
}

function soleDescendingField<I extends { scan: ScanRow }>(
  run: QueryRun<I>,
  tuning: Tuning,
): string | undefined {
  const [order, ...more] = run.sort;
  return !tuning.forceScan &&
    run.search === null &&
    run.dataset.readsRecentRows === true &&
    run.query.group === undefined &&
    more.length === 0 &&
    order?.direction === "desc"
    ? order.field
    : undefined;
}

function newestWalkOf<I extends { scan: ScanRow }>(
  run: QueryRun<I>,
  tuning: Tuning,
): NewestPapersRequest["field"] | null {
  // The walk goes in another order than the scan, so it can keep another item of a paper.
  if (run.needsExactCount || run.paperOf !== null) return null;
  const field = soleDescendingField(run, tuning);
  if (field === "dateModified") return field;
  const topPapersReadsThisOrder = run.filter === undefined;
  return field === "dateAdded" && !topPapersReadsThisOrder ? field : null;
}

function topPapersReader<I extends { scan: ScanRow }>(
  run: QueryRun<I>,
  recentRows: true | undefined,
  tuning: Tuning,
): ((page: TopPapersPage) => Read<TopPapers>) | undefined {
  if (run.filter !== undefined) return undefined;
  const field = soleDescendingField(run, tuning);
  if (field === "dateAdded" || field === "dateModified")
    return (page) => readTopPapersByDate(field, page);
  if (field !== "lastActivity" || !recentRows) return undefined;
  const uses = Object.entries(run.uses ?? {}).flatMap(([indexedKey, use]) => {
    const parsed = parseIndexedKey(indexedKey);
    const library =
      parsed &&
      run.libraries.find((target) => target.groupID === parsed.groupID);
    return library
      ? [{ libraryID: library.libraryID, key: parsed.key, use }]
      : [];
  });
  return (page) => readTopPapersByActivity(uses, page);
}

function byKeysThenKey<S extends { readonly key: string }>(
  sorts: readonly SortSpec[],
  libraries: readonly TargetLibrary[],
): (a: Match<S>, b: Match<S>) => number {
  const descending = sorts.map((sort) => sort.direction === "desc");
  return (a, b) => {
    for (const [i, isDescending] of descending.entries()) {
      const x = a.keys[i]!;
      const y = b.keys[i]!;
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      const order = compareScalars(x, y);
      if (order !== 0) return isDescending ? -order : order;
    }
    if (a.scan.key !== b.scan.key) return a.scan.key < b.scan.key ? -1 : 1;
    if (a.library === b.library) return 0;
    const x = formatIndexedKey(a.scan.key, libraries[a.library]!.groupID);
    const y = formatIndexedKey(b.scan.key, libraries[b.library]!.groupID);
    return x < y ? -1 : x > y ? 1 : 0;
  };
}
