import type { SetupActions } from "#desktop/welcome/setup-actions.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Layer, Stream } from "effect";
import { expect } from "vitest";

import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";
import { resolveLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";

import { LibraryTree } from "./library-tree.tsx";
import { LibrarySearch } from "./search-box.tsx";

import { makeLibraryHost } from "#__fixtures__/library.ts";
import { makeWelcomeHost } from "#__fixtures__/welcome.ts";
import { WelcomeBanner } from "#desktop/welcome/banner.tsx";

const READY: ZoteroReadsState = {
  state: "ready",
  error: null,
  moved: false,
  dbFileMissing: false,
  activeReadMode: null,
};

const SCOPE = resolveLibraryScope(
  [{ libraryID: 1, type: "user", name: null, groupID: null }],
  { mode: "all" },
);

const closesWhileWaiting = Effect.fnUntraced(function* (
  started: Deferred.Deferred<void>,
  runner: ViewRunner,
  settled: Promise<void>,
) {
  let done = false;
  const settling = settled.then(() => {
    done = true;
  });
  yield* Deferred.await(started);
  yield* Effect.yieldNow;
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
            Layer.mock(LibraryScope, {
              changes: Stream.make({
                current: SCOPE,
                all: SCOPE,
                invalid: false,
                effective: { mode: "all" },
                libraryRows: null,
              }),
            }),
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
    yield* closesWhileWaiting(started, runner, tree.settled);
  }),
);

it.effect("settles a search when the view closes", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const host = yield* Effect.acquireDisposable(
      Effect.promise(() =>
        makeLibraryHost({
          services: Layer.mock(ItemLookup, {
            openSession: Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
            ),
            stateChanges: Stream.make({
              _tag: "Ready",
              updating: false,
            } as const),
          }),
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
    yield* closesWhileWaiting(started, runner, search.open("figures"));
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
          setupActions: stubService<SetupActions>("SetupActions", {}),
        },
        { searchLibrary: () => {} },
        stubService<HTMLElement>("HTMLElement", {}),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => banner.unload()));
      yield* closesWhileWaiting(started, runner, banner.settled);
    }),
);
