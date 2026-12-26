import type { Fiber } from "effect";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  FiberHandle,
  FiberSet,
  Layer,
  Option,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";

import type { Item } from "@zotlit/db";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { awaitOwned } from "@zotlit/plugin-kernel/effect-fiber.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { isScopeClosed } from "@zotlit/plugin-kernel/effect-scope.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import { searchIndex } from "@zotlit/zotero-reads/client/events.ts";
import { readActionItem } from "@zotlit/zotero-reads/client/read-item.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { selectorKey } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type {
  AvailableLibrary,
  ResolvedLibraryScope,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import type {
  SearchHit as ReadsSearchHit,
  SearchIndexState,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import type { SearchTarget } from "./guidance.ts";
import { awaitingCopyOf, openSearchTarget } from "./guidance.ts";
import { SearchComponent } from "./search-component.ts";
import type {
  AwaitingCopy,
  SearchComponentCause,
  SearchComponentMissing,
  SearchState,
} from "./search-state.ts";
import { IDLE, sameSearchState, searchStateOf } from "./search-state.ts";

import { LibraryScope, scopeChanges } from "#obsidian/library-scope/service.ts";
import { ReadRefusalNotice } from "#obsidian/library-source/read-feedback.ts";
import { LibrarySource } from "#obsidian/library-source/tag.ts";
import { packNotice } from "#obsidian/managed-binary/pack-notice.ts";
import { UseLedger } from "#obsidian/use-ledger/service.ts";

export const DEFAULT_LIMIT = 100;

export interface SearchOptions {
  limit?: number;
  libraries?: readonly AvailableLibrary[];
  cited?: readonly string[];
}

export interface SearchHit extends ReadsSearchHit {
  library: AvailableLibrary | null;
  cited: boolean;
}

export class SearchFailed extends Schema.TaggedError<
  SearchFailed,
  { readonly brand: unique symbol }
>()("SearchFailed", {}) {}

export interface ItemLookupSession {
  search(
    query: string,
    opts?: SearchOptions,
  ): Effect.Effect<SearchHit[], SearchFailed>;
}

export class ItemLookup extends Context.Service<
  ItemLookup,
  {
    search(query: string, opts?: SearchOptions): Effect.Effect<SearchHit[]>;
    item(indexedKey: string): Effect.Effect<Item | null>;
    readonly openSession: Effect.Effect<ItemLookupSession, never, Scope.Scope>;
    readonly state: Effect.Effect<SearchState>;
    readonly stateChanges: Stream.Stream<SearchState>;
    open(target: SearchTarget): Effect.Effect<void>;
  }
>()("zotlit/item-lookup/ItemLookup") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    ItemLookup: ItemLookup;
  }
}

const logInterrupted = (query: string) =>
  Effect.logDebug("Search interrupted").pipe(
    Effect.annotateLogs({ queryLength: query.length }),
  );

const deferredStart = { startImmediately: false } as const;

const runSearch = <E>(fork: Effect.Effect<Fiber.Fiber<SearchHit[], E>>) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(fork, (fiber) => awaitOwned(fiber, restore)),
  );

export const layerItemLookup = Layer.effect(
  ItemLookup,
  Effect.gen(function* () {
    const zoteroReads = yield* ZoteroReads;
    const { reads } = zoteroReads;
    const libraryScope = yield* LibraryScope;
    const useLedger = yield* UseLedger;
    const component = yield* SearchComponent;
    const host = yield* PluginHost;
    const notices = yield* Effect.context<
      DeviceStorage | Notifier | PluginHost
    >();
    const scope = yield* Scope.Scope;
    const oneShots = yield* FiberSet.make<SearchHit[]>();
    const prewarms = yield* FiberSet.make<void>();
    const sessions = new Set<
      FiberHandle.FiberHandle<SearchHit[], SearchFailed>
    >();
    let missing: SearchComponentMissing | null = null;
    let index: SearchIndexState = IDLE;
    let copy: AwaitingCopy | null = null;
    const state = yield* SubscriptionRef.make<SearchState>(IDLE);
    const startable = () => missing === null && index._tag === "Idle";
    const idle = yield* SubscriptionRef.make(startable());
    const publish = Effect.andThen(
      SubscriptionRef.update(state, (before) => {
        const next = searchStateOf(missing, index, copy);
        return sameSearchState(before, next) ? before : next;
      }),
      Effect.suspend(() => SubscriptionRef.set(idle, startable())),
    );
    const indexIs = (next: SearchIndexState) =>
      Effect.suspend(() => {
        index = next;
        return publish;
      });
    const readComponent = Effect.flatMap(component.missing, (next) =>
      Effect.suspend(() => {
        missing = next;
        return Effect.as(publish, next);
      }),
    );
    const readIndex = Effect.suspend(() =>
      zoteroReads.reads.SearchIndexStatus(),
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed<SearchIndexState>({
          _tag: "Unavailable",
          problem: error.message,
        }),
      ),
      Effect.flatMap((next) => indexIs(next)),
    );
    const stateChanges = SubscriptionRef.changes(state).pipe(
      Stream.changesWith(sameSearchState),
    );
    const open = Effect.fn("ItemLookup.open")((target: SearchTarget) =>
      Effect.sync(() => openSearchTarget(target, host)),
    );
    yield* forkEach(searchIndex(zoteroReads), (next) => indexIs(next));
    if (component.changes)
      yield* forkEach(component.changes, () => readComponent);
    yield* forkEach(zoteroReads.changes, () => readIndex);
    const source = yield* Effect.serviceOption(LibrarySource);
    if (Option.isSome(source))
      yield* forkEach(source.value.viewChanges, (view) =>
        Effect.suspend(() => {
          copy = awaitingCopyOf(view.status);
          return publish;
        }),
      );

    const searchItems = (
      libraries: readonly AvailableLibrary[],
      query: string,
      {
        limit,
        cited,
      }: {
        limit: number;
        cited?: readonly string[];
      },
    ): Effect.Effect<SearchHit[], SearchFailed> =>
      Effect.gen(function* () {
        const labels =
          libraries.length > 1
            ? new Map(libraries.map((library) => [library.libraryID, library]))
            : null;
        const citedKeys = new Set(cited);
        const absent = yield* readComponent;
        if (absent !== null) {
          if (query.trim() !== "")
            yield* packNotice("core", packStatusOf(absent.cause)).pipe(
              Effect.provide(notices),
            );
          return [];
        }
        const t0 = yield* Clock.currentTimeMillis;
        const hits = yield* reads.SearchItems({
          libraryIDs: libraries.map((library) => library.libraryID),
          query,
          limit,
          ...(query.trim() === ""
            ? { uses: yield* useLedger.uses, ...(cited ? { cited } : {}) }
            : {}),
        });
        yield* Effect.logDebug("Search completed").pipe(
          Effect.annotateLogs({
            libraries: libraries.length,
            queryLength: query.length,
            hits: hits.length,
            durationMs: (yield* Clock.currentTimeMillis) - t0,
          }),
        );
        return hits.map((hit): SearchHit => ({
          ...hit,
          library: labels?.get(hit.item.libraryID) ?? null,
          cited: citedKeys.has(hit.item.indexedKey),
        }));
      }).pipe(
        Effect.catchTags({
          ReadTooLarge: (error) =>
            Effect.logDebug("Online library search refused").pipe(
              Effect.annotateLogs({ reason: error.reason }),
              Effect.as([]),
            ),
          SearchIndexBuilding: () => Effect.as(readIndex, []),
          SearchComponentMissing: () => Effect.as(readIndex, []),
          SearchIndexIncomplete: ({ message }) =>
            Effect.logDebug("Search answered empty; index not complete").pipe(
              Effect.annotateLogs({ problem: message }),
              Effect.andThen(readIndex),
              Effect.as([]),
            ),
          DbUnavailable: (error) =>
            Effect.logDebug("Search answered empty; database unavailable").pipe(
              Effect.annotateLogs({ error }),
              Effect.andThen(readIndex),
              Effect.as([]),
            ),
        }),
        Effect.catch((error) => logFailure(error)),
        Effect.catchDefect((defect) => logFailure(defect)),
        withLogCategory("item-lookup"),
      );

    const requestOf = (
      query: string,
      opts: SearchOptions | undefined,
    ): Effect.Effect<Effect.Effect<SearchHit[], SearchFailed> | undefined> =>
      Effect.map(libraryScope.current, (current) => {
        const limit = opts?.limit ?? DEFAULT_LIMIT;
        const libraries = opts?.libraries ?? current?.available ?? [];
        if (limit <= 0 || libraries.length === 0) return undefined;
        return searchItems(libraries, query, {
          limit,
          cited: opts?.cited,
        }).pipe(Effect.provideService(ReadRefusalNotice, true));
      });

    const prewarm = (resolved: ResolvedLibraryScope | null) => {
      const libraries = resolved?.available ?? [];
      if (libraries.length === 0) return Effect.void;
      return FiberSet.run(
        prewarms,
        Effect.ignore(searchItems(libraries, "", { limit: 1 })),
      ).pipe(Effect.asVoid);
    };

    const search = Effect.fn("ItemLookup.search")(function* (
      query: string,
      opts?: SearchOptions,
    ) {
      const request = yield* requestOf(query, opts);
      if (request === undefined) return [];
      const exit = yield* runSearch(
        FiberSet.run(
          oneShots,
          Effect.orElseSucceed(request, (): SearchHit[] => []),
          deferredStart,
        ),
      );
      if (Exit.isSuccess(exit)) return exit.value;
      yield* logInterrupted(query);
      return [];
    }, withLogCategory("item-lookup"));

    const openSession = Effect.gen(function* () {
      const sessionScope = yield* Scope.fork(scope);
      yield* Effect.addFinalizer(() => Scope.close(sessionScope, Exit.void));
      const handle = yield* FiberHandle.make<SearchHit[], SearchFailed>().pipe(
        Scope.provide(sessionScope),
      );
      sessions.add(handle);
      yield* Scope.addFinalizer(
        sessionScope,
        Effect.sync(() => sessions.delete(handle)),
      );
      let latest: Deferred.Deferred<SearchHit[], SearchFailed> | undefined;
      const session: ItemLookupSession = {
        search: Effect.fn("ItemLookup.session.search")(function* (
          query: string,
          opts?: SearchOptions,
        ) {
          if (isScopeClosed(sessionScope)) return [];
          const request = yield* requestOf(query, opts);
          const answer = yield* Deferred.make<SearchHit[], SearchFailed>();
          latest = answer;
          const settled = yield* Effect.gen(function* () {
            if (request === undefined) return [];
            const exit = yield* runSearch(
              FiberHandle.run(handle, request, deferredStart),
            );
            if (Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause))
              return yield* exit;
            yield* logInterrupted(query);
            const newest = latest;
            return newest === answer || newest === undefined
              ? []
              : yield* Deferred.await(newest);
          }).pipe(
            Effect.onInterrupt(() => Deferred.succeed(answer, [])),
            Effect.exit,
          );
          yield* Deferred.done(answer, settled);
          return yield* settled;
        }, withLogCategory("item-lookup")),
      };
      return session;
    }).pipe(Effect.withSpan("ItemLookup.openSession"));

    const currentResult = yield* libraryScope.current;
    let scopeKey = scopeKeyOf(currentResult);
    yield* forkEach(scopeChanges(libraryScope.changes), ({ current }) =>
      Effect.gen(function* () {
        const next = scopeKeyOf(current);
        if (next !== scopeKey) {
          scopeKey = next;
          yield* Effect.forkIn(
            Effect.all(
              [
                FiberSet.clear(oneShots),
                ...[...sessions].map(FiberHandle.clear),
              ],
              { concurrency: 1, discard: true },
            ),
            scope,
            { startImmediately: true },
          );
        }
        yield* prewarm(current);
      }),
    );

    yield* forkEach(
      Stream.changes(SubscriptionRef.changes(idle)).pipe(Stream.drop(1)),
      (now) =>
        now
          ? Effect.flatMap(libraryScope.current, (current) => prewarm(current))
          : Effect.void,
    );
    yield* Effect.forkScoped(Effect.andThen(readComponent, readIndex));

    yield* Effect.logInfo("Item lookup ready");
    const readyScope = yield* libraryScope.current;
    yield* prewarm(readyScope);
    return ItemLookup.of({
      search,
      item: Effect.fn("ItemLookup.item")((indexedKey: string) =>
        Effect.provideService(
          readActionItem(indexedKey),
          ZoteroReads,
          zoteroReads,
        ),
      ),
      openSession,
      state: SubscriptionRef.get(state).pipe(
        Effect.withSpan("ItemLookup.state"),
      ),
      stateChanges,
      open,
    });
  }).pipe(withLogCategory("item-lookup")),
);

function packStatusOf(cause: SearchComponentCause): PackBinaryStatus | null {
  return cause.kind === "unsupported-platform" ? null : cause;
}

function logFailure(error: unknown): Effect.Effect<never, SearchFailed> {
  return Effect.logError("Search failed").pipe(
    Effect.annotateLogs({ error }),
    Effect.andThen(SearchFailed.make({})),
  );
}

function scopeKeyOf(resolved: ResolvedLibraryScope | null): string {
  return (resolved?.available ?? [])
    .map((library) => `${selectorKey(library.selector)}@${library.libraryID}`)
    .join(",");
}
