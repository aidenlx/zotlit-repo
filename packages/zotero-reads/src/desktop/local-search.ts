import type { FileReadsConfig, ReadsConfig } from "#contract/rpc.ts";
import type { ReadCopy } from "#worker/connection.ts";
import type { SearchIndexEvent } from "#worker/item-search.ts";
import type { ItemSearchRequest } from "#worker/item-search.ts";
import { Effect, Fiber, Layer, PubSub, Scope, Stream } from "effect";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { ZoteroDatabase } from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import type { LocalSearchFollow } from "@zotlit/db/search";
import {
  followLocalSearchIndex,
  localSearchPragmas,
  prepareLocalSearchRecords,
  searchSizes,
  storeLocalSearchMark,
  writeLocalSearchBatch,
} from "@zotlit/db/search";
import { fullTextSearch } from "@zotlit/item-lookup";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

import {
  DbUnavailable,
  fileConfigOf,
  SearchIndexBuilding,
  SearchIndexIncomplete,
} from "#contract/rpc.ts";
import { Connection, toDbUnavailable } from "#worker/connection.ts";
import {
  hitsWithItems,
  ItemSearch,
  NO_SEARCH_TOKENIZER,
} from "#worker/item-search.ts";
import { SEARCH_BUDGET_MIB } from "#worker/replica-driver.ts";

type SearchIndexConfig = NonNullable<FileReadsConfig["searchIndex"]>;

const SIZES = searchSizes(SEARCH_BUDGET_MIB);
const PRAGMAS = localSearchPragmas(SIZES.cacheKiB);

interface Attached {
  readonly sequence: number;
  readonly db: ZoteroDatabase;
}

interface LocalIndex {
  readonly config: SearchIndexConfig;
  readonly sqlite: DatabaseSync;
  attached: Attached | null;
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

function openIndex(config: SearchIndexConfig): LocalIndex {
  mkdirSync(dirname(config.path), { recursive: true });
  const sqlite = new DatabaseSync(config.path, { allowExtension: true });
  try {
    loadSearchTokenizer(sqlite, config.library);
    sqlite.exec(PRAGMAS.index);
  } catch (cause) {
    sqlite.close();
    throw cause;
  }
  return { config, sqlite, attached: null };
}

function detach(index: LocalIndex): void {
  if (index.attached === null) return;
  index.attached = null;
  index.sqlite.exec("detach database zotero");
}

function attach(index: LocalIndex, copy: ReadCopy): ZoteroDatabase {
  if (index.attached?.sequence === copy.sequence) return index.attached.db;
  detach(index);
  index.sqlite.prepare("attach database ? as zotero").run(copy.uri);
  index.sqlite.exec(PRAGMAS.clone("zotero"));
  const db = connectClient(index.sqlite, { jit: true });
  prepareLocalSearchRecords(db);
  index.attached = { sequence: copy.sequence, db };
  return db;
}

const PROGRESS_STEPS = 20;

const progressStep = ({ done, total }: { done: number; total: number }) =>
  Math.floor((done * PROGRESS_STEPS) / Math.max(total, 1));

function inTransaction<A>(index: LocalIndex, write: () => A): A {
  index.sqlite.exec("begin immediate");
  try {
    const result = write();
    index.sqlite.exec("commit");
    return result;
  } catch (cause) {
    if (index.sqlite.isTransaction) index.sqlite.exec("rollback");
    throw cause;
  }
}

function writeBatch(
  index: LocalIndex,
  db: ZoteroDatabase,
  follow: LocalSearchFollow,
): number {
  return inTransaction(index, () =>
    writeLocalSearchBatch(db, follow, SIZES.batchRows),
  );
}

export interface LocalItemSearchOptions {
  readonly onDrain?: (phase: "started" | "ended") => Effect.Effect<void>;
}

export const layerLocalItemSearch = (
  initial: FileReadsConfig | null,
  options: LocalItemSearchOptions = {},
): Layer.Layer<ItemSearch, never, Connection> =>
  Layer.effect(ItemSearch)(
    Effect.gen(function* () {
      const connection = yield* Connection;
      const scope = yield* Scope.Scope;
      let config: FileReadsConfig | null = initial;
      let index: LocalIndex | null = null;
      let state: IndexState = { _tag: "Idle" };
      const events = yield* PubSub.unbounded<SearchIndexEvent>();
      const announce = (building: SearchIndexEvent["building"]) =>
        PubSub.publish(events, { _tag: "search-index" as const, building });

      const halt = Effect.suspend(() =>
        (state._tag === "Building" || state._tag === "Updating") &&
        state.fiber !== null
          ? Effect.asVoid(Fiber.interrupt(state.fiber))
          : Effect.void,
      );

      const stop = Effect.suspend(() => {
        const building = state._tag === "Building";
        return Effect.andThen(
          halt,
          Effect.suspend(() => {
            state = { _tag: "Idle" };
            if (index !== null) detach(index);
            return building ? announce(null) : Effect.void;
          }),
        );
      });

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
          index = openIndex(search);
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
        new SearchIndexIncomplete({
          message:
            state._tag === "Failed"
              ? `The search index is not complete: ${state.message}`
              : "The search index is not complete",
        });

      const following = (sequence: number) =>
        (state._tag === "Building" || state._tag === "Updating") &&
        state.sequence === sequence;

      const drainPhase = (phase: "started" | "ended") =>
        options.onDrain?.(phase) ?? Effect.void;

      const drain = (
        open: LocalIndex,
        copy: ReadCopy,
        follow: LocalSearchFollow,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* connection.borrow;
            if (connection.readCopy?.(client)?.sequence !== copy.sequence) {
              if (following(copy.sequence)) state = { _tag: "Idle" };
              return;
            }
            for (;;) {
              if (!following(copy.sequence)) return;
              const db = attach(open, copy);
              const written = yield* Effect.try({
                try: () => writeBatch(open, db, follow),
                catch: toDbUnavailable,
              });
              if (written === 0) break;
              if (state._tag === "Building") {
                const step = progressStep(state);
                state.done += written;
                if (progressStep(state) !== step)
                  yield* announce({ done: state.done, total: state.total });
              }
              yield* Effect.yieldNow;
            }
            if (follow._tag === "update") {
              const db = attach(open, copy);
              yield* Effect.try({
                try: () => storeLocalSearchMark(db, follow.mark),
                catch: toDbUnavailable,
              });
            }
            const built = state._tag === "Building";
            state = { _tag: "Ready", sequence: copy.sequence };
            if (built) yield* announce(null);
          }),
        ).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              const built = state._tag === "Building";
              if (following(copy.sequence))
                state = {
                  _tag: "Failed",
                  message: error.message,
                  sequence: copy.sequence,
                };
              return built;
            }).pipe(
              Effect.flatMap((built) => (built ? announce(null) : Effect.void)),
              Effect.andThen(
                Effect.logWarning(
                  "The index of the local Zotero database could not be built",
                ).pipe(Effect.annotateLogs({ problem: error.message })),
              ),
            ),
          ),
          Effect.ensuring(drainPhase("ended")),
        );

      const prepare = Effect.fnUntraced(function* (
        open: LocalIndex,
        copy: ReadCopy,
        directory: string,
      ) {
        if ("sequence" in state && state.sequence !== undefined) {
          if (copy.sequence < state.sequence) return STALE;
          if (copy.sequence === state.sequence)
            return state._tag === "Building"
              ? new SearchIndexBuilding({
                  done: state.done,
                  total: state.total,
                })
              : null;
        }
        const building = state._tag === "Building";
        yield* halt;
        state = { _tag: "Idle" };
        const db = attach(open, copy);
        const outcome = yield* Effect.try({
          try: () => {
            const next = followLocalSearchIndex(db, {
              tokenizerVersion: open.config.version,
              directory,
            });
            if (next._tag === "update" && next.changes <= SIZES.batchRows) {
              writeBatch(open, db, next);
              storeLocalSearchMark(db, next.mark);
            }
            return next;
          },
          catch: toDbUnavailable,
        }).pipe(Effect.result);
        if (outcome._tag === "Failure") {
          state = {
            _tag: "Failed",
            message: outcome.failure.message,
            sequence: copy.sequence,
          };
          if (building) yield* announce(null);
          yield* Effect.logWarning(
            "The index of the local Zotero database could not be updated",
          ).pipe(Effect.annotateLogs({ problem: outcome.failure.message }));
          return FAILED;
        }
        const follow = outcome.success;
        if (follow._tag === "update") {
          if (building) yield* announce(null);
          if (follow.changes <= SIZES.batchRows) {
            state = { _tag: "Ready", sequence: copy.sequence };
            return null;
          }
          const updating: IndexState = {
            _tag: "Updating",
            sequence: copy.sequence,
            fiber: null,
          };
          state = updating;
          yield* drainPhase("started");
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
        state = next;
        yield* announce({ done: follow.done, total });
        yield* drainPhase("started");
        next.fiber = yield* Effect.forkIn(drain(open, copy, follow), scope);
        return new SearchIndexBuilding({ done: follow.done, total });
      });

      const fullText = (
        request: ItemSearchRequest,
        search: SearchIndexConfig,
        databasePath: string,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* connection.borrow;
            const copy = connection.readCopy?.(client) ?? null;
            if (copy === null)
              return yield* new DbUnavailable({
                message: "The Zotero database has no read copy",
              });
            const open = opened(search, copy);
            if (open === null) return yield* incomplete();
            const building = yield* prepare(open, copy, dirname(databasePath));
            if (building === STALE) return STALE;
            if (building === FAILED) return yield* incomplete();
            if (building !== null) return yield* building;
            const db = attach(open, copy);
            return yield* Effect.try({
              try: () =>
                hitsWithItems(
                  client,
                  fullTextSearch(db, {
                    ...request,
                    slipTerms: SIZES.slipTerms,
                  }),
                ),
              catch: toDbUnavailable,
            });
          }),
        );

      const followChange = Effect.scoped(
        Effect.gen(function* () {
          const search = config?.searchIndex ?? null;
          if (search === null || config === null || index === null) return;
          const client = yield* connection.borrow;
          const copy = connection.readCopy?.(client) ?? null;
          const open = copy === null ? null : opened(search, copy);
          if (copy !== null && open !== null)
            yield* prepare(open, copy, dirname(config.databasePath));
        }),
      ).pipe(Effect.ignore);

      yield* connection.changes.pipe(
        Stream.filter((event) => event._tag === "changed"),
        Stream.runForEach(() => followChange),
        Effect.forkIn(scope),
      );

      return ItemSearch.of({
        changes: Stream.fromPubSub(events),
        search: Effect.fn("ItemSearch.local.search")(function* (
          request: ItemSearchRequest,
        ) {
          const search = config?.searchIndex ?? null;
          if (search === null || config === null)
            return yield* new DbUnavailable({ message: NO_SEARCH_TOKENIZER });
          for (;;) {
            const hits = yield* fullText(request, search, config.databasePath);
            if (hits !== STALE) return hits;
          }
        }),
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
        }),
        status: Effect.sync((): PackBinaryStatus => {
          if (!config?.searchIndex) return { kind: "pack-absent" };
          return state._tag === "Failed"
            ? { kind: "failed", detail: state.message }
            : { kind: "ready", version: String(config.searchIndex.version) };
        }),
      });
    }),
  );
