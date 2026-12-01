import type { WelcomeHostOptions } from "#__fixtures__/welcome.ts";
// @vitest-environment happy-dom
import type { SetupActions } from "#desktop/welcome/setup-actions.ts";
import { Effect, Layer } from "effect";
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
import type {
  QueryViewResult,
  QueryViewRow,
} from "@zotlit/query-views/worker/item-query/query-view.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import type { AvailableLibrary } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { ItemActions } from "./item-actions.ts";
import type { LibraryViewDeps } from "./view.ts";
import { LibraryView } from "./view.ts";

import { libraryScopeLayer, makeLibraryHost } from "#__fixtures__/library.ts";
import { buildSettings } from "#__fixtures__/settings.ts";

let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
});

async function openView(
  services: Layer.Layer<never> = Layer.empty,
  options: WelcomeHostOptions = {},
) {
  const app = stubService<App>("App", { scope: new Scope() });
  const plugin = new PluginStub(app, { __VERSION__: 10 });
  const settings = cleanup.use(await buildSettings({ plugin }));
  await settings.bridge.runPromise(settings.loaded);
  const host = cleanup.use(
    await makeLibraryHost({
      ...options,
      services: Layer.merge(Layer.succeed(PluginSettings, settings), services),
    }),
  );
  const view = new LibraryView(
    stubService<WorkspaceLeaf & { app: App }>("WorkspaceLeaf", {
      app,
      updateHeader: () => {},
    }),
    stubService<LibraryViewDeps>("LibraryViewDeps", {
      app,
      registry: host.registry,
      welcome: {
        registry: host.registry,
        setupActions: stubService<SetupActions>("SetupActions", {}),
      },
      items: stubService<ItemActions>("ItemActions", {}),
      opener: stubService<LibraryViewDeps["opener"]>("Opener", {}),
      literatureNotes: stubService<LibraryViewDeps["literatureNotes"]>(
        "LiteratureNotes",
        { on: () => () => {} },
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
