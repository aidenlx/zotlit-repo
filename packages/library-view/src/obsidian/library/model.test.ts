import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Layer,
  Option,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect } from "vitest";

import {
  openTargetCommand,
  viewTargetOpener,
} from "@zotlit/annotations/obsidian/attachment-open/view-opener.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import type { SearchState } from "@zotlit/plugin-services/obsidian/item-lookup/search-state.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { QueryService } from "@zotlit/query-views/obsidian/item-query/service.ts";
import type { QueryViewOutcome } from "@zotlit/query-views/worker/item-query/query-view.ts";
import type { QueryViewRequest } from "@zotlit/query-views/worker/item-query/query-view.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { resolveLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";

import { readOnView, waitForRead } from "./model.ts";

import { libraryScopeLayer, makeLibraryHost } from "#__fixtures__/library.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { itemNodeAtom } from "#obsidian/library/atoms.ts";
import { makeCardModel, patchCard } from "#obsidian/library/card-model.ts";
import { libraryItemCommand } from "#obsidian/library/item-actions.ts";
import {
  makeSearchModel,
  patchSearch,
} from "#obsidian/library/search-model.ts";
import { LibraryViewStorage } from "#obsidian/library/storage.ts";
import {
  makeTreeModel,
  patchTree,
  refreshTree,
} from "#obsidian/library/tree-model.ts";

const EMPTY: QueryViewOutcome = {
  kind: "result",
  result: {
    libraries: [{ type: "personal" }],
    query: { filter: null, fields: [], sort: [], limit: null },
    returnedCount: 0,
    matchedCount: 0,
    truncated: false,
    warnings: [],
    rows: [],
  },
};
const FILED_NOWHERE: QueryViewOutcome = {
  kind: "result",
  result: {
    libraries: [{ type: "personal" }],
    query: { filter: null, fields: [], sort: [], limit: null },
    returnedCount: 1,
    matchedCount: 1,
    truncated: false,
    warnings: [],
    rows: [{ indexedKey: "BBBB2345", values: { collections: [] } }],
  },
};
const LIBRARIES = [
  { selector: { type: "personal" as const }, libraryID: 1, name: null },
];
const scope = resolveLibraryScope(
  [{ libraryID: 1, type: "user", name: null, groupID: null }],
  { mode: "all" },
);

const reach = (count: SubscriptionRef.SubscriptionRef<number>, n: number) =>
  SubscriptionRef.changes(count).pipe(
    Stream.filter((value) => value >= n),
    Stream.take(1),
    Stream.runDrain,
  );

it.effect(
  "interrupts a Reading Card read on close and leaves the other leaf reading",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<string>();
      const cancelled = yield* Queue.unbounded<string>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeLibraryHost({
            services: Layer.mock(QueryService, {
              run: (request) =>
                Effect.promise((signal) => {
                  const key = request.context?.item ?? request.filter ?? "";
                  Queue.offerUnsafe(started, key);
                  return new Promise<QueryViewOutcome>((resolve) => {
                    signal.addEventListener(
                      "abort",
                      () => {
                        Queue.offerUnsafe(cancelled, key);
                        resolve(EMPTY);
                      },
                      { once: true },
                    );
                  });
                }),
            }),
          }),
        ),
      );
      const first = makeCardModel(() => null);
      const second = makeCardModel(() => null);
      const releaseFirst = host.registry.mount(first.state);
      yield* Effect.addFinalizer(() => Effect.sync(releaseFirst));
      const releaseSecond = host.registry.mount(second.state);
      yield* Effect.addFinalizer(() => Effect.sync(releaseSecond));
      host.registry.update(first.session, patchCard({ key: "AAAA2345" }));
      host.registry.update(second.session, patchCard({ key: "BBBB2345" }));
      yield* Queue.takeN(started, 4);
      releaseFirst();
      const firstCancelled = yield* Queue.takeN(cancelled, 2);
      expect(firstCancelled.every((key) => key.includes("AAAA2345"))).toBe(
        true,
      );
      releaseSecond();
      yield* Queue.takeN(cancelled, 2);
      expect(Queue.sizeUnsafe(started)).toBe(0);
      expect(Queue.sizeUnsafe(cancelled)).toBe(0);
    }),
);

it.effect(
  "interrupts the search that a new target replaces and the search its leaf closes",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<string>();
      const cancelled = yield* Queue.unbounded<string>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeLibraryHost({
            services: Layer.merge(
              libraryScopeLayer(),
              Layer.mock(ItemLookup, {
                openSession: Effect.succeed({
                  search: (words: string) =>
                    Effect.promise<SearchHit[]>((signal) => {
                      Queue.offerUnsafe(started, words);
                      return new Promise((resolve) =>
                        signal.addEventListener(
                          "abort",
                          () => {
                            Queue.offerUnsafe(cancelled, words);
                            resolve([]);
                          },
                          { once: true },
                        ),
                      );
                    }),
                }),
              }),
            ),
          }),
        ),
      );
      const model = makeSearchModel();
      const release = host.registry.mount(model.loaded);
      yield* Effect.addFinalizer(() => Effect.sync(release));
      host.registry.update(
        model.session,
        patchSearch({
          text: "first",
          request: { node: { kind: "recent" }, scope: { mode: "all" } },
        }),
      );
      const item = yield* Queue.take(started);
      expect(item).toBe("first");
      host.registry.update(
        model.session,
        patchSearch({
          text: "second",
          request: { node: { kind: "recent" }, scope: { mode: "all" } },
        }),
      );
      const startedSecond = yield* Queue.take(started);
      expect(startedSecond).toBe("second");
      const cancelledFirst = yield* Queue.take(cancelled);
      expect(cancelledFirst).toBe("first");
      release();
      const cancelledSecond = yield* Queue.take(cancelled);
      expect(cancelledSecond).toBe("second");
      expect(Queue.sizeUnsafe(started)).toBe(0);
      expect(Queue.sizeUnsafe(cancelled)).toBe(0);
    }),
);

it.effect.each([
  {
    name: "the first build",
    initial: { _tag: "Building", done: 3, total: 7 } as const,
  },
  {
    name: "a background update",
    initial: { _tag: "Ready", updating: true } as const,
  },
])("reruns a Library search with no keystroke when $name ends", ({ initial }) =>
  Effect.gen(function* () {
    const states = yield* Queue.unbounded<SearchState>();
    const calls = yield* SubscriptionRef.make(0);
    let hits: SearchHit[] = [];
    let state: SearchState = initial;
    const host = yield* Effect.acquireDisposable(
      Effect.promise(() =>
        makeLibraryHost({
          services: Layer.merge(
            libraryScopeLayer(),
            Layer.mock(ItemLookup, {
              openSession: Effect.succeed({
                search: () =>
                  SubscriptionRef.update(calls, (n) => n + 1).pipe(
                    Effect.as(hits),
                  ),
              }),
              state: Effect.sync(() => state),
              stateChanges: Stream.concat(
                Stream.make(initial),
                Stream.fromQueue(states),
              ),
            }),
          ),
        }),
      ),
    );
    const model = makeSearchModel();
    const release = host.registry.mount(model.loaded);
    yield* Effect.addFinalizer(() => Effect.sync(release));
    host.registry.update(
      model.session,
      patchSearch({
        text: "figures",
        request: { node: { kind: "recent" }, scope: { mode: "all" } },
      }),
    );
    yield* reach(calls, 1);
    yield* waitForRead(host.registry, model.loaded);
    expect(host.registry.get(model.found)?.keys).toEqual([]);

    hits = [
      stubService<SearchHit>("SearchHit", {
        item: stubService<SearchHit["item"]>("Item", {
          indexedKey: "AAAAAAAA",
        }),
      }),
    ];
    const before = yield* SubscriptionRef.get(calls);
    state = { _tag: "Ready", updating: false };
    yield* Queue.offer(states, state);
    yield* reach(calls, before + 1);
    yield* waitForRead(host.registry, model.loaded);
    expect(host.registry.get(model.found)?.keys).toEqual(["AAAAAAAA"]);
  }),
);

it.effect(
  "reloads tree reads for database changes and keeps them through presentation changes",
  () =>
    Effect.gen(function* () {
      const calls: QueryViewRequest[] = [];
      const collections = yield* SubscriptionRef.make(0);
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeLibraryHost({
            services: Layer.mergeAll(
              Layer.mock(QueryService, {
                run: (request) =>
                  Effect.sync(() => {
                    calls.push(request);
                    return EMPTY;
                  }),
              }),
              Layer.mock(LibraryScope, {
                changes: Stream.make({
                  current: scope,
                  all: scope,
                  invalid: false,
                  effective: { mode: "all" },
                  libraryRows: null,
                }),
              }),
            ),
          }),
        ),
      );
      const reads = host.context;
      const original = yield* Effect.provideContext(ZoteroReads, reads);
      Object.assign(original, { snapshot: Effect.succeed(original.reads) });
      Object.assign(original.reads, {
        CollectionPaths: <
          const _AsQueue extends boolean = false,
          const Discard = false,
        >(
          _input: object,
          options?: { readonly discard?: Discard },
        ) =>
          SubscriptionRef.update(collections, (n) => n + 1).pipe(
            Effect.as(
              (options?.discard ? undefined : []) as Discard extends true
                ? void
                : readonly (readonly string[])[],
            ),
          ),
      });
      const model = makeTreeModel();
      const release = host.registry.mount(model.state);
      yield* Effect.addFinalizer(() => Effect.sync(release));
      host.registry.update(model.session, refreshTree);
      host.registry.update(model.session, patchTree({ listRead: true }));
      yield* waitForRead(host.registry, model.loaded);
      yield* waitForRead(host.registry, model.tagList);
      yield* waitForRead(host.registry, model.unread);
      const before = calls.length;
      const beforeCollections = yield* SubscriptionRef.get(collections);
      host.registry.update(
        model.session,
        patchTree({
          open: true,
          expanded: new Set(["collection"]),
          tagFilter: "method",
          facets: ["pdf"],
        }),
      );
      yield* waitForRead(host.registry, model.loaded);
      expect(calls).toHaveLength(before);
      const collectionsValue = yield* SubscriptionRef.get(collections);
      expect(collectionsValue).toBe(beforeCollections);
      host.publish({ _tag: "changed" });
      yield* reach(collections, beforeCollections + 1);
      yield* waitForRead(host.registry, model.loaded);
      expect(calls.length).toBeGreaterThan(before);
    }),
);

it.effect(
  "interrupts a leaf's Collection lookup on close while another leaf's finishes",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<string>();
      const cancelled = yield* Queue.unbounded<string>();
      const land = new Map<string, () => void>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeLibraryHost({
            services: Layer.mergeAll(
              Layer.mock(LibraryScope, {
                libraries: Effect.succeed(LIBRARIES),
              }),
              Layer.mock(QueryService, {
                run: (request) =>
                  Effect.promise((signal) => {
                    const key = request.filter ?? "";
                    Queue.offerUnsafe(started, key);
                    return new Promise<QueryViewOutcome>((resolve) => {
                      land.set(key, () => resolve(FILED_NOWHERE));
                      signal.addEventListener(
                        "abort",
                        () => {
                          Queue.offerUnsafe(cancelled, key);
                          resolve(EMPTY);
                        },
                        { once: true },
                      );
                    });
                  }),
              }),
            ),
          }),
        ),
      );
      const first = itemNodeAtom("AAAA2345");
      const second = itemNodeAtom("BBBB2345");
      const releaseFirst = host.registry.mount(first);
      const releaseSecond = host.registry.mount(second);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          releaseFirst();
          releaseSecond();
        }),
      );
      const keys = yield* Queue.takeN(started, 2);
      const firstKey = keys.find((key) => key.includes("AAAA2345"))!;
      const secondKey = keys.find((key) => key.includes("BBBB2345"))!;
      releaseFirst();
      const item = yield* Queue.take(cancelled);
      expect(item).toBe(firstKey);
      land.get(secondKey)!();
      yield* waitForRead(host.registry, second);
      expect(AsyncResult.value(host.registry.get(second))).toEqual(
        Option.some({ kind: "library", library: { type: "personal" } }),
      );
      expect(Queue.sizeUnsafe(cancelled)).toBe(0);
    }),
);

it.effect("releases the tree's read snapshot when its leaf closes", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const released = yield* Deferred.make<void>();
    const api = stubService<ZoteroReads["Service"]["reads"]>("ZoteroReadsApi", {
      CollectionPaths: () =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    });
    const state: import("@zotlit/zotero-reads/client/service.ts").ZoteroReadsState =
      {
        state: "ready",
        error: null,
        moved: false,
        dbFileMissing: false,
        activeReadMode: null,
      };
    const host = yield* Effect.acquireDisposable(
      Effect.promise(() =>
        makeLibraryHost({
          services: Layer.mergeAll(
            Layer.mock(LibraryScope, {
              changes: Stream.make({
                current: scope,
                all: scope,
                invalid: false,
                effective: { mode: "all" },
                libraryRows: null,
              }),
            }),
            Layer.mock(QueryService, { run: () => Effect.succeed(EMPTY) }),
            Layer.mock(ZoteroReads, {
              current: Effect.succeed(state),
              changes: Stream.make(state),
              events: Stream.empty,
              reads: api,
              snapshot: Effect.acquireRelease(Effect.succeed(api), () =>
                Deferred.succeed(released, undefined),
              ),
            }),
          ),
        }),
      ),
    );
    const model = makeTreeModel();
    const release = host.registry.mount(model.state);
    yield* Effect.addFinalizer(() => Effect.sync(release));
    host.registry.update(model.session, refreshTree);
    host.registry.update(model.session, patchTree({ listRead: true }));
    yield* Deferred.await(started);
    expect(Deferred.isDoneUnsafe(released)).toBe(false);
    release();
    yield* Deferred.await(released);
  }),
);

it.effect("runs shared item gestures together across leaves", () =>
  Effect.gen(function* () {
    const host = yield* Effect.acquireDisposable(
      Effect.promise(() => makeLibraryHost()),
    );
    const release = host.registry.mount(libraryItemCommand);
    yield* Effect.addFinalizer(() => Effect.sync(release));
    const started = yield* Queue.unbounded<string>();
    const cancelled: string[] = [];
    const finish = new Map<string, () => void>();
    const finished = yield* Queue.unbounded<string>();
    const request = (key: string) =>
      Effect.promise(
        (signal) =>
          new Promise<void>((resolve) => {
            Queue.offerUnsafe(started, key);
            finish.set(key, resolve);
            signal.addEventListener(
              "abort",
              () => {
                cancelled.push(key);
                resolve();
              },
              { once: true },
            );
          }),
      ).pipe(Effect.ensuring(Queue.offer(finished, key)));
    const first = request("first");
    const second = request("second");
    host.registry.set(libraryItemCommand, first);
    const item = yield* Queue.take(started);
    expect(item).toBe("first");
    host.registry.set(libraryItemCommand, second);
    const startedSecond = yield* Queue.take(started);
    expect(startedSecond).toBe("second");
    finish.get("second")!();
    const finishedSecond = yield* Queue.take(finished);
    expect(finishedSecond).toBe("second");
    expect(cancelled).toEqual([]);
    finish.get("first")!();
    const finishedFirst = yield* Queue.take(finished);
    expect(finishedFirst).toBe("first");
    expect(Queue.sizeUnsafe(started)).toBe(0);
    expect(Queue.sizeUnsafe(finished)).toBe(0);
  }),
);

it.effect(
  "settles pending Library commands quietly when the registry closes",
  () =>
    Effect.gen(function* () {
      const saving = yield* Deferred.make<void>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeLibraryHost({
            services: Layer.mock(PluginSettings, {
              update: () => Effect.succeed(defaults),
              flush: Deferred.succeed(saving, undefined).pipe(
                Effect.andThen(Effect.never),
              ),
            }),
          }),
        ),
      );
      host.registry.mount(libraryItemCommand);
      host.registry.mount(openTargetCommand);
      const storage = new LibraryViewStorage(host.registry, () => null);
      const acting = yield* Deferred.make<void>();
      let actInterrupted = false;
      host.registry.set(
        libraryItemCommand,
        Deferred.succeed(acting, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              actInterrupted = true;
            }),
          ),
        ),
      );
      const opening = yield* Deferred.make<void>();
      let openInterrupted = false;
      viewTargetOpener(host.registry, {
        open: () =>
          Deferred.succeed(opening, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                openInterrupted = true;
              }),
            ),
          ),
      }).open({ kind: "attachment", attachmentKey: "ABCD2345" }, false);
      const saved = storage.save().catch((error: unknown) => error);
      yield* Deferred.await(acting);
      yield* Deferred.await(opening);
      yield* Deferred.await(saving);
      storage.close();
      yield* Effect.promise(() => host.close());
      expect(actInterrupted).toBe(true);
      expect(openInterrupted).toBe(true);
      const savedResult = yield* Effect.promise(() => saved);
      expect(savedResult).toBeUndefined();
    }),
);

it.effect(
  "settles a read on the view runner with its value, its failure or the view's close",
  () =>
    Effect.gen(function* () {
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() => makeLibraryHost()),
      );
      const runner = makeViewRunner(host.registry);
      const read = Atom.make<AsyncResult.AsyncResult<string, Error>>(
        AsyncResult.initial(),
      );
      const answers = [
        readOnView(runner.run, host.registry, read),
        readOnView(runner.run, host.registry, read),
      ];
      host.registry.set(read, AsyncResult.success("value"));
      const firstSettled = yield* Effect.promise(() => answers[0]!);
      expect(firstSettled).toBe(true);
      const secondSettled = yield* Effect.promise(() => answers[1]!);
      expect(secondSettled).toBe(true);
      host.registry.set(read, AsyncResult.initial());
      const failed = readOnView(runner.run, host.registry, read);
      host.registry.set(read, AsyncResult.fail(new Error("read failed")));
      const failedResult = yield* Effect.promise(() => failed);
      expect(failedResult).toBe(true);
      host.registry.set(read, AsyncResult.initial());
      const closed = readOnView(runner.run, host.registry, read);
      yield* Effect.promise(() => runner[Symbol.asyncDispose]());
      const closedResult = yield* Effect.promise(() => closed);
      expect(closedResult).toBe(false);
      const onView = yield* Effect.promise(() =>
        readOnView(runner.run, host.registry, read),
      );
      expect(onView).toBe(false);
    }),
);

const countsHost = Effect.fnUntraced(function* () {
  const sent: QueryViewRequest[] = [];
  const treeStarted = yield* Deferred.make<void>();
  const treeRead = yield* Deferred.make<void>();
  const host = yield* Effect.acquireDisposable(
    Effect.promise(() =>
      makeLibraryHost({
        services: Layer.mergeAll(
          Layer.mock(LibraryScope, {
            changes: Stream.make({
              current: scope,
              all: scope,
              invalid: false,
              effective: { mode: "all" },
              libraryRows: null,
            }),
            libraries: Effect.succeed(LIBRARIES),
          }),
          Layer.mock(QueryService, {
            run: (request) =>
              Effect.gen(function* () {
                sent.push(request);
                if (request.group === "collections[]") {
                  yield* Deferred.succeed(treeStarted, undefined);
                  yield* Deferred.await(treeRead);
                }
                return EMPTY;
              }),
          }),
        ),
      }),
    ),
  );
  const model = makeTreeModel();
  const release = host.registry.mount(model.state);
  const releaseStats = host.registry.mount(model.stats);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      releaseStats();
      release();
    }),
  );
  host.registry.update(model.session, patchTree({ node: { kind: "recent" } }));
  host.registry.update(model.session, refreshTree);
  return {
    host,
    model,
    sent,
    counts: () =>
      sent.filter(({ group, limit }) => group === undefined && limit === null),
    settle: Effect.repeat(
      Effect.promise(() => yieldToMain()),
      { times: 4 },
    ),
    treeStarted: Deferred.await(treeStarted),
    endTree: Deferred.succeed(treeRead, undefined),
  };
});

it.effect("counts the facets only after the tree has read its counts", () =>
  Effect.gen(function* () {
    const { host, model, counts, settle, treeStarted, endTree } =
      yield* countsHost();
    host.registry.update(model.session, patchTree({ listRead: true }));
    yield* treeStarted;
    yield* settle;
    expect(counts()).toEqual([]);
    yield* endTree;
    yield* waitForRead(host.registry, model.stats);
    expect(counts()).toHaveLength(4);
  }),
);

it.effect("sends no tree read and no count until the list has settled", () =>
  Effect.gen(function* () {
    const { host, model, sent, counts, settle, treeStarted, endTree } =
      yield* countsHost();
    yield* settle;
    expect(sent).toEqual([]);
    host.registry.update(model.session, patchTree({ listRead: true }));
    yield* treeStarted;
    yield* endTree;
    yield* waitForRead(host.registry, model.tagList);
    yield* waitForRead(host.registry, model.stats);
    expect(sent.map(({ group }) => group)).toContain("tags[].name");
    expect(counts()).toHaveLength(4);
  }),
);
