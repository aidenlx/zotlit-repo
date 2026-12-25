import type {
  FileReadsConfig,
  ReadsConfig,
  SearchIndexState,
} from "#contract/rpc.ts";
import type { ReadCopy } from "#worker/connection.ts";
import type { ReadWith } from "#worker/item-scan.ts";
import type {
  ItemSearchRequest,
  SearchIndexEvent,
} from "#worker/item-search.ts";
import { Effect, Fiber, Layer, PubSub, Scope, Stream } from "effect";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import { readDatabaseLayout } from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import type { LocalSearchFollow, LocalSearchSource } from "@zotlit/db/search";
import {
  followLocalSearchIndex,
  localSearchPragmas,
  searchSizes,
  writeLocalSearchStep,
  writeLocalUnitStep,
} from "@zotlit/db/search";
import { foundNothing } from "@zotlit/item-query";
import type {
  MarksRequest,
  PaperNamesRequest,
  SearchCursor,
  SearchIndexCoverage,
  SearchRequest,
} from "@zotlit/item-query";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { failureFacts } from "@zotlit/shared/log-text";

import type { FileReplaced } from "./replaceable-file.ts";
import {
  deleteDatabase,
  isDamaged,
  openReplaceable,
} from "./replaceable-file.ts";
import { loadSearchTokenizer } from "./search-tokenizer.ts";

import {
  DbUnavailable,
  fileConfigOf,
  progressStep,
  READY,
  sameSearchIndexState,
  SearchComponentMissing,
  SearchIndexBuilding,
  SearchIndexIncomplete,
} from "#contract/rpc.ts";
import { Connection, toDbUnavailable } from "#worker/connection.ts";
import { fullTextSearch } from "#worker/full-text.ts";
import {
  hitsWithItems,
  ItemSearch,
  searchIndexEvent,
} from "#worker/item-search.ts";
import { makeReadGate } from "#worker/read-gate.ts";
import { SEARCH_BUDGET_MIB } from "#worker/replica-driver.ts";
import {
  findUnits,
  INDEX_UNAVAILABLE,
  indexFailed,
  markUnits,
  marksFailed,
  namedPapers,
  unreadAsNull,
  newestPapers,
  noMarks,
} from "#worker/unit-search.ts";

type SearchIndexConfig = NonNullable<FileReadsConfig["searchIndex"]>;

const SIZES = searchSizes(SEARCH_BUDGET_MIB);
const PRAGMAS = localSearchPragmas(SIZES.cacheKiB);

/** A replaced file gives a new connection to those that already hold the index. */
interface LocalIndex {
  readonly config: SearchIndexConfig;
  sqlite: DatabaseSync;
  db: ZoteroWriteDatabase;
  attached: number | null;
}

type IndexState =
  | { readonly _tag: "Idle" }
  | {
      readonly _tag: "Building";
      readonly sequence: number;
      done: number;
      readonly total: number;
      fiber: Fiber.Fiber<void> | null;
    }
  | {
      readonly _tag: "Updating";
      readonly sequence: number;
      fiber: Fiber.Fiber<void> | null;
    }
  | { readonly _tag: "Ready"; readonly sequence: number }
  | {
      readonly _tag: "Failed";
      readonly message: string;
      readonly sequence: number;
    };

const STALE = Symbol("stale");
const FAILED = Symbol("failed");

const openIndex = (
  config: SearchIndexConfig,
  onReplaced: () => void,
): LocalIndex =>
  openReplaceable(
    config.path,
    (sqlite) => {
      loadSearchTokenizer(sqlite, config.library);
      sqlite.exec(PRAGMAS.index);
      return { config, sqlite, db: connectClient(sqlite), attached: null };
    },
    onReplaced,
  );

function detach(index: LocalIndex): void {
  index.attached = null;
  if (
    index.sqlite.isOpen &&
    index.db.get("select 1 from pragma_database_list where name = 'zotero'") !==
      undefined
  )
    index.sqlite.exec("detach database zotero");
}

function attach(index: LocalIndex, copy: ReadCopy): ZoteroWriteDatabase {
  if (index.attached === copy.sequence) return index.db;
  detach(index);
  index.sqlite.prepare("attach database ? as zotero").run(copy.uri);
  index.attached = copy.sequence;
  index.sqlite.exec(PRAGMAS.clone("zotero"));
  return index.db;
}

const detachAtEnd = (index: LocalIndex) =>
  Effect.addFinalizer(() => Effect.sync(() => detach(index)));

const logWarning = (message: string, error: unknown) =>
  Effect.logWarning(message).pipe(
    Effect.annotateLogs({ failure: failureFacts(error) }),
    withLogCategory("zotero-reads", "local-search"),
  );

const MISSING: SearchIndexState = {
  _tag: "ComponentMissing",
  component: "search-tokenizer",
};

const NO_TOKENIZER = {
  _tag: "Unavailable",
  reason: "search-tokenizer",
} as const;

interface IndexAnswers<A> {
  /** The answer with no Search Tokenizer. */
  readonly missing: A;
  /** The answer when the index fails to open. */
  readonly failed: A;
  readonly caught: (error: unknown) => Effect.Effect<A>;
}

export interface LocalItemSearchOptions {
  readonly unitWindow?: number;
  readonly betweenSlices?: Effect.Effect<void>;
}

export const layerLocalItemSearch = (
  initial: FileReadsConfig | null,
  { unitWindow, betweenSlices = Effect.void }: LocalItemSearchOptions = {},
): Layer.Layer<ItemSearch, never, Connection> =>
  Layer.effect(ItemSearch)(
    Effect.gen(function* () {
      const connection = yield* Connection;
      const scope = yield* Scope.Scope;
      const gate = yield* makeReadGate;
      const nextBuildStep = Effect.andThen(betweenSlices, gate.buildTurn);
      let config: FileReadsConfig | null = initial;
      let index: LocalIndex | null = null;
      let state: IndexState = { _tag: "Idle" };
      const viewOf = (): SearchIndexState => {
        if (!config?.searchIndex) return MISSING;
        switch (state._tag) {
          case "Idle":
            return { _tag: "Idle" };
          case "Building":
            return { _tag: "Building", done: state.done, total: state.total };
          case "Updating":
            return { _tag: "Ready", updating: true };
          case "Ready":
            return READY;
          case "Failed":
            return { _tag: "Incomplete", problem: state.message };
        }
      };
      const events = yield* PubSub.unbounded<SearchIndexEvent | FileReplaced>();
      const onReplaced = () =>
        PubSub.publishUnsafe(events, {
          _tag: "search-file-replaced",
          file: "index",
        });
      let published = viewOf();
      const announce = Effect.suspend(() => {
        const now = viewOf();
        if (sameSearchIndexState(published, now)) return Effect.void;
        published = now;
        return PubSub.publish(events, searchIndexEvent(now));
      });
      const become = (next: IndexState) =>
        Effect.suspend(() => {
          state = next;
          return announce;
        });

      const halt = Effect.suspend(() =>
        (state._tag === "Building" || state._tag === "Updating") &&
        state.fiber !== null
          ? Effect.asVoid(Fiber.interrupt(state.fiber))
          : Effect.void,
      );

      const stop = Effect.andThen(
        halt,
        Effect.suspend(() => {
          if (index !== null) detach(index);
          return become({ _tag: "Idle" });
        }),
      );

      const close = Effect.andThen(
        stop,
        Effect.sync(() => {
          index?.sqlite.close();
          index = null;
        }),
      );
      yield* Effect.addFinalizer(() => close);

      const opened = (
        search: SearchIndexConfig,
        copy: ReadCopy,
      ): LocalIndex | null => {
        if (state._tag === "Failed" && copy.sequence <= state.sequence)
          return null;
        if (index !== null) return index;
        try {
          index = openIndex(search, onReplaced);
          return index;
        } catch (cause) {
          state = {
            _tag: "Failed",
            message: cause instanceof Error ? cause.message : String(cause),
            sequence: copy.sequence,
          };
          return null;
        }
      };

      const incomplete = () =>
        SearchIndexIncomplete.make({
          message:
            state._tag === "Failed"
              ? `The search index is not complete: ${state.message}`
              : "The search index is not complete",
        });

      const following = (sequence: number) =>
        (state._tag === "Building" || state._tag === "Updating") &&
        state.sequence === sequence;

      const buildUnits = (open: LocalIndex, copy: ReadCopy) =>
        Effect.gen(function* () {
          while (following(copy.sequence)) {
            const written = yield* Effect.try({
              try: () => writeLocalUnitStep(attach(open, copy)),
              catch: toDbUnavailable,
            });
            if (written === 0) return;
            yield* nextBuildStep;
          }
        }).pipe(
          Effect.catch((error) =>
            logWarning(
              "The unit index of the local Zotero database could not be built",
              error,
            ),
          ),
        );

      const drain = (
        open: LocalIndex,
        copy: ReadCopy,
        follow: LocalSearchFollow,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* connection.borrow;
            yield* detachAtEnd(open);
            if (connection.readCopy?.(client)?.sequence !== copy.sequence) {
              if (following(copy.sequence)) yield* become({ _tag: "Idle" });
              return;
            }
            for (;;) {
              if (!following(copy.sequence)) return;
              const written = yield* Effect.try({
                try: () =>
                  writeLocalSearchStep(
                    attach(open, copy),
                    follow,
                    SIZES.batchRows,
                  ),
                catch: toDbUnavailable,
              });
              if (written === 0) break;
              if (state._tag === "Building") {
                const step = progressStep(state);
                state.done = Math.min(state.done + written, state.total);
                if (progressStep(state) !== step) yield* announce;
              }
              yield* nextBuildStep;
            }
            if (state._tag === "Building")
              yield* become({
                _tag: "Updating",
                sequence: copy.sequence,
                fiber: state.fiber,
              });
            yield* buildUnits(open, copy);
            if (following(copy.sequence))
              yield* become({ _tag: "Ready", sequence: copy.sequence });
          }),
        ).pipe(
          Effect.catch((error) =>
            Effect.suspend(() =>
              following(copy.sequence)
                ? become({
                    _tag: "Failed",
                    message: error.message,
                    sequence: copy.sequence,
                  })
                : Effect.void,
            ).pipe(
              Effect.andThen(
                logWarning(
                  "The index of the local Zotero database could not be built",
                  error,
                ),
              ),
            ),
          ),
        );

      const prepare = Effect.fnUntraced(function* (
        open: LocalIndex,
        copy: ReadCopy,
        clone: Omit<LocalSearchSource, "tokenizerVersion" | "file">,
      ) {
        if (state._tag !== "Idle") {
          if (copy.sequence < state.sequence) return STALE;
          if (copy.sequence === state.sequence)
            return state._tag === "Building"
              ? SearchIndexBuilding.make({
                  done: state.done,
                  total: state.total,
                })
              : null;
        }
        yield* halt;
        state = { _tag: "Idle" };
        const followClone = () => {
          const db = attach(open, copy);
          const next = followLocalSearchIndex(db, {
            tokenizerVersion: open.config.version,
            file: copy.file,
            ...clone,
          });
          if (next._tag === "update" && next.changes <= SIZES.batchRows)
            writeLocalSearchStep(db, next, SIZES.batchRows);
          return next;
        };
        const outcome = yield* Effect.try({
          try: () => {
            try {
              return followClone();
            } catch (cause) {
              if (!isDamaged(open.sqlite, cause)) throw cause;
              open.sqlite.close();
              deleteDatabase(open.config.path);
              onReplaced();
              Object.assign(open, openIndex(open.config, onReplaced));
              return followClone();
            }
          },
          catch: toDbUnavailable,
        }).pipe(Effect.result);
        if (outcome._tag === "Failure") {
          yield* become({
            _tag: "Failed",
            message: outcome.failure.message,
            sequence: copy.sequence,
          });
          yield* logWarning(
            "The index of the local Zotero database could not be updated",
            outcome.failure,
          );
          return FAILED;
        }
        const follow = outcome.success;
        if (follow._tag === "update") {
          if (follow.changes <= SIZES.batchRows && !follow.units) {
            yield* become({ _tag: "Ready", sequence: copy.sequence });
            return null;
          }
          const updating: IndexState = {
            _tag: "Updating",
            sequence: copy.sequence,
            fiber: null,
          };
          yield* become(updating);
          updating.fiber = yield* Effect.forkIn(
            drain(open, copy, follow),
            scope,
          );
          return null;
        }
        const total = follow.done + follow.pending;
        const next: IndexState = {
          _tag: "Building",
          sequence: copy.sequence,
          done: follow.done,
          total,
          fiber: null,
        };
        yield* become(next);
        next.fiber = yield* Effect.forkIn(drain(open, copy, follow), scope);
        return SearchIndexBuilding.make({ done: follow.done, total });
      });

      const onIndex = (search: SearchIndexConfig, databasePath: string) =>
        Effect.gen(function* () {
          yield* gate.enter("worker-paced");
          const client = yield* connection.borrow;
          const copy = connection.readCopy?.(client) ?? null;
          if (copy === null)
            return yield* DbUnavailable.make({
              message: "The Zotero database has no read copy",
            });
          const open = opened(search, copy);
          yield* announce;
          if (open === null) {
            const failed = index;
            if (failed === null) return FAILED;
            yield* detachAtEnd(failed);
            return {
              client,
              copy,
              open: failed,
              building: null,
              incomplete: true,
            };
          }
          yield* detachAtEnd(open);
          const building = yield* prepare(open, copy, {
            directory: dirname(databasePath),
            layout: readDatabaseLayout(client),
          });
          if (building === STALE) return STALE;
          if (building === FAILED)
            return { client, copy, open, building: null, incomplete: true };
          return { client, copy, open, building, incomplete: false };
        });

      const fullText = (
        request: ItemSearchRequest,
        search: SearchIndexConfig,
        databasePath: string,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const ready = yield* onIndex(search, databasePath);
            if (ready === STALE) return STALE;
            if (ready === FAILED || ready.incomplete)
              return yield* incomplete();
            const { client, copy, open, building } = ready;
            if (building !== null) return yield* building;
            const index = yield* Effect.try({
              try: () => attach(open, copy),
              catch: toDbUnavailable,
            });
            const hits = yield* fullTextSearch(
              (f) =>
                Effect.try({ try: () => f(index), catch: toDbUnavailable }),
              { ...request, slipTerms: SIZES.slipTerms },
            );
            return yield* Effect.try({
              try: () => hitsWithItems(client, hits),
              catch: toDbUnavailable,
            });
          }),
        );

      const current = <A, E>(attempt: Effect.Effect<A | typeof STALE, E>) =>
        Effect.gen(function* () {
          for (;;) {
            const answer = yield* attempt;
            if (answer !== STALE) return answer;
          }
        });

      const followChange = Effect.scoped(
        Effect.gen(function* () {
          const search = config?.searchIndex ?? null;
          if (search === null || config === null || index === null) return;
          const client = yield* connection.borrow;
          const copy = connection.readCopy?.(client) ?? null;
          const open = copy === null ? null : opened(search, copy);
          yield* announce;
          if (copy === null || open === null) return;
          yield* detachAtEnd(open);
          yield* prepare(open, copy, {
            directory: dirname(config.databasePath),
            layout: readDatabaseLayout(client),
          });
        }),
      ).pipe(Effect.ignore);

      const readOnIndex = <A>(
        answers: IndexAnswers<A>,
        use: (
          readWith: ReadWith<DbUnavailable>,
          items: SearchIndexCoverage["state"],
          unitsUpdating: boolean,
        ) => Effect.Effect<A>,
      ) =>
        Effect.suspend(() => {
          const search = config?.searchIndex ?? null;
          if (search === null || config === null)
            return Effect.succeed(answers.missing);
          const { databasePath } = config;
          return current(
            Effect.scoped(
              Effect.gen(function* () {
                const ready = yield* onIndex(search, databasePath);
                if (ready === STALE) return STALE;
                if (ready === FAILED) return answers.failed;
                const { copy, open, building, incomplete } = ready;
                const updating = state._tag === "Updating";
                return yield* use(
                  (f) =>
                    Effect.try({
                      try: () => f(attach(open, copy)),
                      catch: toDbUnavailable,
                    }),
                  incomplete
                    ? INDEX_UNAVAILABLE
                    : building === null
                      ? { _tag: "Ready", updating }
                      : {
                          _tag: "Building",
                          done: building.done,
                          total: building.total,
                        },
                  incomplete || updating,
                );
              }),
            ),
          ).pipe(Effect.catch((error) => answers.caught(error)));
        });

      const findFrom = (request: SearchRequest, cursor?: SearchCursor) =>
        readOnIndex(
          {
            missing: foundNothing(request.kinds, NO_TOKENIZER),
            failed: foundNothing(request.kinds, INDEX_UNAVAILABLE),
            caught: indexFailed(request.kinds),
          },
          (readWith, items, unitsUpdating) =>
            findUnits(readWith, request, {
              items,
              unitsUpdating,
              window: unitWindow,
              ...(cursor !== undefined && { cursor }),
            }),
        );

      yield* connection.changes.pipe(
        Stream.filter((event) => event._tag === "changed"),
        Stream.runForEach(() => followChange),
        Effect.forkIn(scope),
      );

      return ItemSearch.of({
        countRequest: gate.countRequest,
        changes: Stream.fromPubSub(events),
        search: Effect.fn("ItemSearch.local.search")(function* (
          request: ItemSearchRequest,
        ) {
          const search = config?.searchIndex ?? null;
          if (search === null || config === null)
            return yield* SearchComponentMissing.make({
              component: "search-tokenizer",
            });
          return yield* current(fullText(request, search, config.databasePath));
        }),
        find: Effect.fn("ItemSearch.local.find")((request: SearchRequest) =>
          findFrom(request),
        ),
        findNext: Effect.fn("ItemSearch.local.findNext")(
          (request: SearchRequest, cursor: SearchCursor) =>
            findFrom(request, cursor),
        ),
        namedPapers: Effect.fn("ItemSearch.local.namedPapers")(
          (request: PaperNamesRequest) =>
            readOnIndex<readonly number[] | null>(
              { missing: null, failed: null, caught: unreadAsNull },
              (readWith, items) => namedPapers(readWith, request, { items }),
            ),
        ),
        newestPapers: Effect.fn("ItemSearch.local.newestPapers")(
          (limit: number) =>
            readOnIndex(
              { missing: null, failed: null, caught: unreadAsNull },
              (readWith, items) => newestPapers(readWith, limit, { items }),
            ),
        ),
        marks: Effect.fn("ItemSearch.local.marks")((request: MarksRequest) =>
          readOnIndex(
            {
              missing: noMarks(request),
              failed: noMarks(request),
              caught: marksFailed(request),
            },
            (readWith) => markUnits(readWith, request),
          ),
        ),
        configure: Effect.fn("ItemSearch.local.configure")(function* (
          next: ReadsConfig,
        ) {
          const file = fileConfigOf(next);
          const before = config?.searchIndex ?? null;
          config = file;
          const after = file?.searchIndex ?? null;
          if (
            before?.library !== after?.library ||
            before?.version !== after?.version ||
            before?.path !== after?.path
          ) {
            yield* close;
            state = { _tag: "Idle" };
          }
          yield* announce;
        }),
        status: Effect.sync(viewOf),
      });
    }),
  );
