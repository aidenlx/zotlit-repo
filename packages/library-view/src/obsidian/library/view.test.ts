import type { WelcomeHostOptions } from "#__fixtures__/welcome.ts";
// @vitest-environment happy-dom
import type { SetupActions } from "#desktop/welcome/setup-actions.ts";
import { Effect, Layer, Option } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { Scope } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { PluginStub } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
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
import type { AvailableLibrary } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { ItemActions } from "./item-actions.ts";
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
    ...options
  }: WelcomeHostOptions & { withWelcome?: boolean } = {},
) {
  const app = stubService<App>("App", {
    scope: new Scope(),
    keymap: stubService<App["keymap"]>("Keymap", {
      pushScope: () => {},
      popScope: () => {},
    }),
  });
  const plugin = new PluginStub(app, { __VERSION__: 10 });
  const settings = cleanup.use(await buildSettings({ plugin }));
  await settings.bridge.runPromise(settings.loaded);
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
                  setupActions: stubService<SetupActions>("SetupActions", {}),
                },
                { searchLibrary },
                el,
              ),
          )
        : Option.none(),
      onDevice: Option.none(),
      setupActions: {
        recovery: { kind: "locate-zotero", locate: Effect.void },
        openSettings: () => {},
      },
      annotationView: { showItem: Option.none() },
      items: stubService<ItemActions>("ItemActions", {}),
      cardFocus: new QueryCardFocus(app),
      opener: stubService<LibraryViewDeps["opener"]>("Opener", {}),
      literatureNotes: stubService<LibraryViewDeps["literatureNotes"]>(
        "LiteratureNotes",
        { on: () => () => {}, propertyNames: () => [], find: () => null },
      ),
    }),
  );
  view.load();
  return { plugin, view, saveData: vi.spyOn(plugin, "saveData") };
}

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

it("logs a failed write of a search typed just before the view closes", async () => {
  const { view, saveData } = await openView();
  const logs = captureLogRecords();
  cleanup.defer(logs.release);
  saveData.mockRejectedValue(new Error("disk full"));
  view.search.type("attention");
  await view.close();
  expect(
    logs.records.filter(
      (record) =>
        record.rawMessage === "The Library View could not keep the search",
    ),
  ).toEqual([objectContaining({ level: "warning" })]);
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

it("opens on the Recent list, with no help action, where the host gives no Welcome", async () => {
  const requests: QueryViewRequest[] = [];
  const { view } = await openView(
    Layer.merge(
      libraryScopeLayer(),
      Layer.mock(QueryService, {
        run: (request) =>
          Effect.sync(() => {
            requests.push(request);
            return {
              kind: "result",
              result: stubService<QueryViewResult>("QueryViewResult", {
                rows: [],
                groups: undefined,
                formulaDiagnostics: undefined,
                truncated: false,
                matchedCount: 0,
                returnedCount: 0,
                warnings: [],
              }),
            };
          }),
      }),
    ),
    { withWelcome: false },
  );
  setMockPlatform({ isMacOS: true });
  cleanup.defer(resetMockPlatform);
  cleanup.defer(() => view.close());
  const focus = vi.spyOn(view.search, "focus");
  const addAction = vi.spyOn(view, "addAction");
  await view.onOpen();
  view.arrive();
  await view.arrived;
  await view.query.settled;

  expect(view.tree.state.node).toEqual({ kind: "recent" });
  expect(requests).toContainEqual(
    objectContaining({
      from: "items",
      sort: [{ field: "lastActivity", direction: "desc" }],
    }),
  );
  expect(view.query.state.getState().phase).toBe("ready");
  expect(focus).toHaveBeenCalledOnce();
  expect(addAction).not.toHaveBeenCalled();
});

it("leaves the keyboard closed on arrival on Mobile", async () => {
  setMockPlatform({ isMobile: true });
  cleanup.defer(resetMockPlatform);
  const { view } = await openView(Layer.empty, { withWelcome: false });
  cleanup.defer(() => view.close());
  const focus = vi.spyOn(view.search, "focus");
  view.arrive();
  await view.arrived;
  expect(focus).not.toHaveBeenCalled();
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
    matchedCount: 2,
    returnedCount: 2,
    warnings: [],
    libraries: [],
  }),
} as const;

async function openWithList(list: ReturnType<QueryService["Service"]["run"]>) {
  const requests: QueryViewRequest[] = [];
  const treeRequested = Promise.withResolvers<void>();
  const isList = (request: QueryViewRequest) =>
    request.sort?.[0]?.field === "lastActivity";
  const opened = await openView(
    Layer.merge(
      libraryScopeLayer(),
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
    matchedCount: 0,
    returnedCount: 0,
    warnings: [],
    libraries: [],
  }),
} as const);
