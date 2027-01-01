import type { WelcomeHostOptions } from "#__fixtures__/welcome.ts";
// @vitest-environment happy-dom
import type { SetupActions } from "#desktop/welcome/setup-actions.ts";
import { it as effectIt } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Stream, SubscriptionRef } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type { App, WorkspaceLeaf } from "obsidian";
import { Menu as ObsidianMenu, Scope } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { PluginStub } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import {
  Menu,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import type { LibraryScopeState } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import type {
  LibrarySync,
  SyncActionView,
} from "@zotlit/plugin-services/obsidian/library-source/sync-action.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { queryFilesAtQuit } from "@zotlit/query-views/__fixtures__/query-view/quit.ts";
import { QueryService } from "@zotlit/query-views/obsidian/item-query/service.ts";
import { QueryCardFocus } from "@zotlit/query-views/obsidian/query-view/card-focus.ts";
import type {
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
} from "@zotlit/query-views/worker/item-query/query-view.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { noWorker } from "@zotlit/zotero-reads/client/settle-on-stop.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import { resolveLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { AvailableLibrary } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { LibraryViewDeps } from "./view.ts";
import { LibraryView } from "./view.ts";

import { libraryScopeLayer, makeLibraryHost } from "#__fixtures__/library.ts";
import { buildSettings } from "#__fixtures__/settings.ts";
import { WelcomeBanner } from "#desktop/welcome/banner.tsx";

let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
});

class OpenedLibraryView extends LibraryView {
  override onOpen(): Promise<void> {
    return super.onOpen();
  }
}

async function openView(
  services: Layer.Layer<never> = Layer.empty,
  {
    withWelcome = true,
    sync = Option.none(),
    openKeySetting = () => {},
    ...options
  }: WelcomeHostOptions & {
    withWelcome?: boolean;
    sync?: Option.Option<LibrarySync>;
    openKeySetting?: () => void;
  } = {},
) {
  const app = stubService<App>("App", {
    scope: new Scope(),
    workspace: stubService<App["workspace"]>("Workspace", {
      activeEditor: null,
      getMostRecentLeaf: () => null,
    }),
    keymap: stubService<App["keymap"]>("Keymap", {
      pushScope: () => {},
      popScope: () => {},
    }),
  });
  const plugin = new PluginStub(app, { __VERSION__: 10 });
  const settings = cleanup.use(await buildSettings({ plugin }));
  await settings.bridge.runPromise(settings.loaded);
  const { files, quit } = queryFilesAtQuit();
  const host = cleanup.use(
    await makeLibraryHost({
      ...options,
      services: Layer.merge(Layer.succeed(PluginSettings, settings), services),
    }),
  );
  const view = new OpenedLibraryView(
    stubService<WorkspaceLeaf & { app: App }>("WorkspaceLeaf", {
      app,
      updateHeader: () => {},
    }),
    stubService<LibraryViewDeps>("LibraryViewDeps", {
      app,
      registry: host.registry,
      welcome: withWelcome
        ? Option.some(
            ({ run, el, searchLibrary }) =>
              new WelcomeBanner(
                {
                  registry: host.registry,
                  run,
                  source: "file",
                  setupActions: stubService<SetupActions>("SetupActions", {}),
                },
                { searchLibrary },
                el,
              ),
          )
        : Option.none(),
      onDevice: Option.none(),
      pdfTexts: Atom.make(null),
      sync,
      setupActions: {
        recovery: { kind: "locate-zotero", locate: Effect.void },
        openSettings: () => {},
        openKeySetting,
      },
      annotationView: { showItem: Option.none() },
      items: stubService<LibraryViewDeps["items"]>("ItemActions", {}),
      cardFocus: new QueryCardFocus(app),
      files,
      opener: stubService<LibraryViewDeps["opener"]>("Opener", {}),
      literatureNotes: stubService<LibraryViewDeps["literatureNotes"]>(
        "LiteratureNotes",
        {
          on: () => () => {},
          propertyNames: () => [],
          find: () => null,
        },
      ),
    }),
  );
  view.load();
  return { plugin, view, saveData: vi.spyOn(plugin, "saveData"), quit };
}

it("writes a search typed just before Obsidian quits", async () => {
  const { plugin, view, quit } = await openView();
  view.search.type("attention");
  await Promise.all(quit());
  expect(plugin.data).toMatchObject({
    "library.document": objectContaining({ search: "attention" }),
  });
});

it("waits for the settings to write a search typed just before the view closes", async () => {
  const { plugin, view, saveData } = await openView();
  const disk = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  cleanup.defer(() => disk.resolve());
  saveData.mockImplementation(async (data) => {
    started.resolve();
    await disk.promise;
    plugin.data = data;
  });
  view.search.type("attention");
  let closed = false;
  const closing = view.close().then(() => {
    closed = true;
  });
  await Promise.race([started.promise, closing]);
  expect(closed).toBe(false);
  disk.resolve();
  await closing;
  expect(plugin.data).toMatchObject({
    "library.document": objectContaining({ search: "attention" }),
  });
});

it("answers closed to a reveal that a second reveal replaces, and to the second when the view closes", async () => {
  const started = Promise.withResolvers<void>();
  const { view } = await openView(
    libraryScopeLayer(
      Effect.andThen(
        Effect.sync(() => started.resolve()),
        Effect.never,
      ),
    ),
  );
  const first = view.reveal("ABCD2345");
  await started.promise;
  const second = view.reveal("BCDE3456");
  expect(await first).toBe("closed");
  await view.close();
  expect(await second).toBe("closed");
});

it("answers closed to a reveal that waits for its query when the view closes during a write", async () => {
  const running = Promise.withResolvers<void>();
  const { view, saveData } = await openView(
    Layer.merge(
      libraryScopeLayer(
        Effect.succeed([
          stubService<AvailableLibrary>("AvailableLibrary", {
            selector: { type: "personal" },
            libraryID: 1,
          }),
        ]),
      ),
      Layer.mock(QueryService, {
        run: (request) =>
          request.limit === 1
            ? Effect.succeed({
                kind: "result",
                result: stubService<QueryViewResult>("QueryViewResult", {
                  rows: [
                    stubService<QueryViewRow>("QueryViewRow", {
                      values: { collections: [] },
                    }),
                  ],
                }),
              })
            : Effect.andThen(
                Effect.sync(() => running.resolve()),
                Effect.never,
              ),
      }),
    ),
  );
  setMockPlatform({ isMacOS: true });
  cleanup.defer(resetMockPlatform);
  view.search.load();
  view.query.load();
  const disk = Promise.withResolvers<void>();
  cleanup.defer(() => disk.resolve());
  saveData.mockImplementation(() => disk.promise);
  view.search.type("attention");
  const revealing = view.reveal("ABCD2345");
  await running.promise;
  expect(view.query.state.getState().phase).toBe("loading");
  const closing = view.close();
  const answer = await revealing;
  disk.resolve();
  await closing;
  expect(answer).toBe("closed");
});

it("settles the arrival's wait for the Welcome decision when the view closes", async () => {
  const counting = Promise.withResolvers<void>();
  const { view } = await openView(Layer.empty, {
    count: () => {
      counting.resolve();
      return new Promise(() => {});
    },
  });
  view.arrive();
  await counting.promise;
  await view.close();
  await view.arrived;
});

const LIST_ROWS = {
  kind: "result",
  result: stubService<QueryViewResult>("QueryViewResult", {
    rows: [
      { indexedKey: "1:ABCD2345", values: { title: "Attention" } },
      { indexedKey: "1:BCDE3456", values: { title: "Transformers" } },
    ],
    groups: undefined,
    formulaDiagnostics: undefined,
    truncated: false,
    overflowed: undefined,
    matchedCount: 2,
    returnedCount: 2,
    warnings: [],
    search: undefined,
    citations: undefined,
    libraries: [],
  }),
} as const;

async function openWithList(
  list: ReturnType<QueryService["Service"]["run"]>,
  scope: Layer.Layer<never> = libraryScopeLayer(),
) {
  const requests: QueryViewRequest[] = [];
  const treeRequested = Promise.withResolvers<void>();
  const isList = (request: QueryViewRequest) =>
    request.sort?.[0]?.field === "lastActivity";
  const opened = await openView(
    Layer.merge(
      scope,
      Layer.mock(QueryService, {
        run: (request) =>
          Effect.suspend(() => {
            requests.push(request);
            if (request.group === "collections[]") treeRequested.resolve();
            return isList(request) ? list : NO_ROWS_READ;
          }),
      }),
    ),
    { withWelcome: false },
  );
  setMockPlatform({ isMacOS: true });
  cleanup.defer(resetMockPlatform);
  cleanup.defer(() => opened.view.close());
  return { ...opened, requests, treeRead: () => treeRequested.promise };
}

it("reads the tree once the list's read has ended, also when its rows never draw", async () => {
  const { view, treeRead } = await openWithList(Effect.succeed(LIST_ROWS));
  vi.spyOn(view.query, "drewRecords").mockImplementation(() => {});
  await view.onOpen();
  await treeRead();
  expect(view.query.state.getState().phase).toBe("ready");
});

effectIt.effect(
  "reads the Recent papers one time when the person changes the libraries to search",
  () =>
    Effect.gen(function* () {
      const both = resolveLibraryScope(
        [
          { libraryID: 1, type: "user", name: null, groupID: null },
          { libraryID: 2, type: "group", name: "Lab", groupID: 7 },
        ],
        { mode: "all" },
      );
      const scope = yield* SubscriptionRef.make<LibraryScopeState>({
        current: both,
        all: both,
        invalid: false,
        effective: { mode: "all" },
        libraryRows: null,
      });
      const listed = yield* Queue.unbounded<void>();
      const { view, requests } = yield* Effect.promise(() =>
        openWithList(
          Effect.as(Queue.offer(listed, undefined), LIST_ROWS),
          Layer.mock(LibraryScope, { changes: SubscriptionRef.changes(scope) }),
        ),
      );
      const librariesRead = () =>
        requests.flatMap(({ sort, libraries }) =>
          sort?.[0]?.field === "lastActivity" && libraries?.mode === "selected"
            ? [libraries.libraries.length]
            : [],
        );
      const settled = Effect.promise(async () => {
        await view.search.settled;
        await view.query.settled;
      });
      yield* Effect.promise(() => view.onOpen());
      yield* Queue.take(listed);
      yield* settled;
      expect(librariesRead()).toEqual([2]);

      yield* SubscriptionRef.update(scope, (state) => ({
        ...state,
        current: { ...both, available: both.available.slice(0, 1) },
      }));
      yield* Queue.take(listed);
      yield* settled;
      expect(librariesRead()).toEqual([2, 1]);
    }),
);

it("reads the tree once a list read has failed because the database worker is gone", async () => {
  const { view, treeRead } = await openWithList(
    Effect.fail(
      noWorker(DbUnavailable.make({ message: "The database worker failed" })),
    ),
  );
  await view.onOpen();
  await treeRead();
  expect(view.query.state.getState().phase).toBe("failed");
});

const NO_ROWS_READ = Effect.succeed({
  kind: "result",
  result: stubService<QueryViewResult>("QueryViewResult", {
    rows: [],
    groups: undefined,
    formulaDiagnostics: undefined,
    truncated: false,
    overflowed: undefined,
    matchedCount: 0,
    returnedCount: 0,
    warnings: [],
    search: undefined,
    citations: undefined,
    libraries: [],
  }),
} as const);

function paneMenu(view: LibraryView): Menu {
  Menu.instances.length = 0;
  view.onPaneMenu(new ObsidianMenu(), "more-options");
  return Menu.instances[0]!;
}

const UP_TO_DATE: SyncActionView = {
  title: "Sync now",
  status: "Up to date.",
  tap: "sync",
  running: false,
  problem: false,
  stop: false,
};

async function openWithSync(
  shown: SyncActionView,
  {
    run = Effect.void,
    stop = Effect.void,
    openKeySetting = () => {},
    later = Stream.never,
  }: {
    run?: Effect.Effect<void>;
    stop?: Effect.Effect<void>;
    openKeySetting?: () => void;
    later?: Stream.Stream<SyncActionView>;
  } = {},
) {
  const { view } = await openView(
    Layer.merge(
      libraryScopeLayer(),
      Layer.mock(QueryService, { run: () => NO_ROWS_READ }),
    ),
    {
      withWelcome: false,
      openKeySetting,
      sync: Option.some({
        changes: Stream.concat(Stream.succeed(shown), later),
        run,
        stop,
      }),
    },
  );
  setMockPlatform({ isMacOS: true });
  cleanup.defer(resetMockPlatform);
  cleanup.defer(() => view.close());
  const actions: HTMLElement[] = [];
  const add = view.addAction.bind(view);
  vi.spyOn(view, "addAction").mockImplementation((icon, title, callback) => {
    const added = add(icon, title, callback);
    actions.push(added);
    return added;
  });
  await view.onOpen();
  const action = actions.find((el) => el.hasAttribute("data-library-sync"));
  if (!action) throw new Error("The Library View has no sync action");
  await vi.waitFor(() => {
    expect(action.getAttribute("aria-label")).toBe(
      `${shown.title}\n${shown.status}`,
    );
  });
  const menuEntry = () =>
    paneMenu(view).items.find((item) => item.section === "action");
  return { view, actions, action, menuEntry };
}

it("shows at once that a tap was taken, before the sync reports, and runs one sync for two taps", async () => {
  let runs = 0;
  const { action, menuEntry } = await openWithSync(UP_TO_DATE, {
    run: Effect.andThen(
      Effect.sync(() => {
        runs += 1;
      }),
      Effect.never,
    ),
  });
  action.click();
  expect(action.hasAttribute("data-running")).toBe(true);
  expect(action.getAttribute("aria-disabled")).toBe("true");
  action.click();
  menuEntry()?.click();
  await vi.waitFor(() => {
    expect(runs).toBe(1);
  });
  expect(menuEntry()?.disabled).toBe(true);
});

it("runs nothing for a tap while the online library syncs", async () => {
  let runs = 0;
  const { action, menuEntry } = await openWithSync(
    { ...UP_TO_DATE, status: "Updating…", tap: null, running: true },
    {
      run: Effect.sync(() => {
        runs += 1;
      }),
    },
  );
  expect(action.hasAttribute("data-running")).toBe(true);
  action.click();
  menuEntry()?.click();
  await Promise.resolve();
  expect(runs).toBe(0);
});

it("offers Stop sync in More options, with the progress under it, while the Worker accepts a stop, and keeps the sync action disabled", async () => {
  let runs = 0;
  let stops = 0;
  const { action, menuEntry } = await openWithSync(
    {
      ...UP_TO_DATE,
      status: "Downloading…",
      tap: null,
      running: true,
      stop: true,
    },
    {
      run: Effect.sync(() => {
        runs += 1;
      }),
      stop: Effect.sync(() => {
        stops += 1;
      }),
    },
  );
  const entry = menuEntry();
  expect(entry).toMatchObject({ icon: "circle-stop", disabled: false });
  expect(entry?.title).toContain("Stop sync");
  expect(entry?.title).toContain("Downloading…");
  entry?.click();
  action.click();
  await vi.waitFor(() => {
    expect(stops).toBe(1);
  });
  expect(runs).toBe(0);
  expect(action.getAttribute("aria-disabled")).toBe("true");
});

it("opens the Zotero API key in the settings from the sync action where no key is set", async () => {
  const openKeySetting = vi.fn();
  const { action, menuEntry } = await openWithSync(
    {
      title: "Add Zotero API key",
      status: "Select the secret.",
      tap: "open-key",
      running: false,
      problem: false,
      stop: false,
    },
    { openKeySetting },
  );
  action.click();
  menuEntry()?.click();
  expect(openKeySetting).toHaveBeenCalledTimes(2);
});
