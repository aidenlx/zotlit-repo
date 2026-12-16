import type { SetupActions } from "#desktop/welcome/setup-actions.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Layer, Stream } from "effect";
import type { App } from "obsidian";
import { Scope } from "obsidian";
import { expect } from "vitest";

import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { QueryService } from "@zotlit/query-views/obsidian/item-query/service.ts";
import type { QueryViewResult } from "@zotlit/query-views/worker/item-query/query-view.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";

import { LibraryTree } from "./library-tree.tsx";
import type { ReadingCardDeps, ReadingCardHost } from "./reading-card.tsx";
import { ReadingCard } from "./reading-card.tsx";
import { LibrarySearch } from "./search-box.tsx";

import { libraryScopeLayer, makeLibraryHost } from "#__fixtures__/library.ts";
import { makeWelcomeHost } from "#__fixtures__/welcome.ts";
import { WelcomeBanner } from "#desktop/welcome/banner.tsx";
import { waitForRead } from "#obsidian/library/model.ts";

const READY: ZoteroReadsState = {
  state: "ready",
  error: null,
  moved: false,
  dbFileMissing: false,
  activeReadMode: null,
};

const closesWhileWaiting = Effect.fnUntraced(function* (
  waiting: Effect.Effect<void>,
  runner: ViewRunner,
  settled: Promise<unknown>,
) {
  let done = false;
  const settling = settled.then(() => {
    done = true;
  });
  yield* waiting;
  expect(done).toBe(false);
  yield* Effect.promise(() => runner[Symbol.asyncDispose]());
  yield* Effect.promise(() => settling);
});

it.effect("settles the tree's wait for its reads when the view closes", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const api = stubService<ZoteroReads["Service"]["reads"]>("ZoteroReadsApi", {
      CollectionPaths: () =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    });
    const host = yield* Effect.acquireDisposable(
      Effect.promise(() =>
        makeLibraryHost({
          services: Layer.mergeAll(
            libraryScopeLayer(),
            Layer.mock(ZoteroReads, {
              current: Effect.succeed(READY),
              changes: Stream.make(READY),
              events: Stream.empty,
              reads: api,
              snapshot: Effect.succeed(api),
            }),
          ),
        }),
      ),
    );
    const runner = makeViewRunner(host.registry);
    const tree = new LibraryTree(
      { registry: host.registry, run: runner.run },
      stubService<ConstructorParameters<typeof LibraryTree>[1]>("TreeHost", {
        prune: () => {},
      }),
    );
    tree.load();
    yield* Effect.addFinalizer(() => Effect.sync(() => tree.unload()));
    tree.refresh();
    tree.showListRead();
    yield* closesWhileWaiting(Deferred.await(started), runner, tree.settled);
  }),
);

it.effect("settles a search when the view closes", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const host = yield* Effect.acquireDisposable(
      Effect.promise(() =>
        makeLibraryHost({
          services: Layer.merge(
            libraryScopeLayer(),
            Layer.mock(ItemLookup, {
              openSession: Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
              ),
              stateChanges: Stream.make({
                _tag: "Ready",
                updating: false,
              } as const),
            }),
          ),
        }),
      ),
    );
    const runner = makeViewRunner(host.registry);
    const search = new LibrarySearch(
      { registry: host.registry, run: runner.run },
      {
        node: () => ({ kind: "recent" }),
        scope: () => ({ mode: "all" }),
        found: () => {},
        keep: () => {},
      },
    );
    search.load();
    yield* Effect.addFinalizer(() => Effect.sync(() => search.unload()));
    yield* closesWhileWaiting(
      Deferred.await(started),
      runner,
      search.open("figures"),
    );
  }),
);

const makeCard = (registry: ReadingCardDeps["registry"], run: ViewRun) =>
  new ReadingCard(
    stubService<ReadingCardDeps>("ReadingCardDeps", {
      app: stubService<App>("App", { scope: new Scope() }),
      registry,
      run,
      opener: stubService<ReadingCardDeps["opener"]>("Opener", {}),
      literatureNotes: stubService<ReadingCardDeps["literatureNotes"]>(
        "LiteratureNotes",
        { on: () => () => {} },
      ),
    }),
    stubService<ReadingCardHost>("ReadingCardHost", {
      row: () => null,
      onEscape: () => {},
    }),
  );

const NO_ROWS_READ = Effect.succeed({
  kind: "result",
  result: stubService<QueryViewResult>("QueryViewResult", { rows: [] }),
} as const);

it.effect(
  "settles the Reading Card's wait for its item when the view closes",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeLibraryHost({
            services: Layer.mergeAll(
              libraryScopeLayer(),
              Layer.mock(QueryService, {
                run: () =>
                  Deferred.succeed(started, undefined).pipe(
                    Effect.andThen(Effect.never),
                  ),
              }),
            ),
          }),
        ),
      );
      const runner = makeViewRunner(host.registry);
      const card = makeCard(host.registry, runner.run);
      card.show("ABCD2345");
      yield* closesWhileWaiting(Deferred.await(started), runner, card.settled);
    }),
);

it.effect(
  "settles the Reading Card's wait for its annotations when the view closes",
  () =>
    Effect.gen(function* () {
      setMockPlatform({ isMacOS: true });
      yield* Effect.addFinalizer(() => Effect.sync(resetMockPlatform));
      const started = yield* Deferred.make<void>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeLibraryHost({
            services: Layer.mergeAll(
              libraryScopeLayer(),
              Layer.mock(QueryService, {
                run: (request) =>
                  request.limit === null
                    ? Deferred.succeed(started, undefined).pipe(
                        Effect.andThen(Effect.never),
                      )
                    : NO_ROWS_READ,
              }),
            ),
          }),
        ),
      );
      const runner = makeViewRunner(host.registry);
      const card = makeCard(host.registry, runner.run);
      card.load();
      yield* Effect.addFinalizer(() => Effect.sync(() => card.unload()));
      card.showDisclosures({ allFields: false, annotations: true });
      card.show("ABCD2345");
      yield* closesWhileWaiting(
        Effect.andThen(
          Deferred.await(started),
          waitForRead(host.registry, card.model.loaded),
        ),
        runner,
        card.settled,
      );
    }),
);

it.effect(
  "settles the Welcome banner's wait for its decision when the view closes",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeWelcomeHost({
            count: () => {
              Deferred.doneUnsafe(started, Effect.void);
              return new Promise(() => {});
            },
          }),
        ),
      );
      const runner = makeViewRunner(host.registry);
      const banner = new WelcomeBanner(
        {
          registry: host.registry,
          run: runner.run,
          source: "file",
          setupActions: stubService<SetupActions>("SetupActions", {}),
        },
        { searchLibrary: () => {} },
        stubService<HTMLElement>("HTMLElement", {}),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => banner.unload()));
      yield* closesWhileWaiting(
        Deferred.await(started),
        runner,
        banner.decided,
      );
    }),
);

it.effect(
  "settles the Welcome banner's wait for the connection when the view closes",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeWelcomeHost({
            count: () => {
              Deferred.doneUnsafe(started, Effect.void);
              return new Promise(() => {});
            },
          }),
        ),
      );
      const runner = makeViewRunner(host.registry);
      const banner = new WelcomeBanner(
        {
          registry: host.registry,
          run: runner.run,
          source: "file",
          setupActions: stubService<SetupActions>("SetupActions", {}),
        },
        { searchLibrary: () => {} },
        stubService<HTMLElement>("HTMLElement", {}),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => banner.unload()));
      yield* closesWhileWaiting(
        Deferred.await(started),
        runner,
        banner.settled,
      );
    }),
);
