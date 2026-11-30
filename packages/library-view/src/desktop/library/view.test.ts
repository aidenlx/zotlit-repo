// @vitest-environment happy-dom
import type { SetupActions } from "#desktop/welcome/setup-actions.ts";
import { Effect, Layer, Stream } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { Scope } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { PluginStub } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { QueryService } from "@zotlit/query-views/desktop/item-query/service.ts";
import type {
  QueryViewResult,
  QueryViewRow,
} from "@zotlit/query-views/worker/item-query/query-view.ts";
import { resolveLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { AvailableLibrary } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { ItemActions } from "./item-actions.ts";
import type { LibraryViewDeps } from "./view.ts";
import { LibraryView } from "./view.ts";

import { makeLibraryHost } from "#__fixtures__/library.ts";
import { buildSettings } from "#__fixtures__/settings.ts";

let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
});

async function openView(services: Layer.Layer<never> = Layer.empty) {
  const app = stubService<App>("App", { scope: new Scope() });
  const plugin = new PluginStub(app, { __VERSION__: 10 });
  const settings = cleanup.use(await buildSettings({ plugin }));
  await settings.bridge.runPromise(settings.loaded);
  const host = cleanup.use(
    await makeLibraryHost({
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
      literatureNotes: stubService<LibraryViewDeps["literatureNotes"]>(
        "LiteratureNotes",
        {},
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
    "library.document": expect.objectContaining({ search: "attention" }),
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
  ).toEqual([expect.objectContaining({ level: "warning" })]);
});

const SCOPE = resolveLibraryScope(
  [{ libraryID: 1, type: "user", name: null, groupID: null }],
  { mode: "all" },
);

const libraryScope = (libraries: LibraryScope["Service"]["libraries"]) =>
  Layer.mock(LibraryScope, {
    changes: Stream.make({
      current: SCOPE,
      all: SCOPE,
      invalid: false,
      effective: { mode: "all" },
      libraryRows: null,
    }),
    libraries,
  });

it("answers closed to a reveal that a second reveal replaces, and to the second when the view closes", async () => {
  const started = Promise.withResolvers<void>();
  const { view } = await openView(
    libraryScope(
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

it("answers closed to a reveal that waits for its query when the view closes", async () => {
  const { view } = await openView(
    Layer.merge(
      libraryScope(
        Effect.succeed([
          stubService<AvailableLibrary>("AvailableLibrary", {
            selector: { type: "personal" },
            libraryID: 1,
          }),
        ]),
      ),
      Layer.mock(QueryService, {
        run: () =>
          Effect.succeed({
            kind: "result",
            result: stubService<QueryViewResult>("QueryViewResult", {
              rows: [
                stubService<QueryViewRow>("QueryViewRow", {
                  values: { collections: [] },
                }),
              ],
            }),
          }),
      }),
    ),
  );
  const waiting = Promise.withResolvers<void>();
  vi.spyOn(view.query, "settled", "get").mockImplementation(() => {
    waiting.resolve();
    return new Promise(() => {});
  });
  const revealing = view.reveal("ABCD2345");
  await waiting.promise;
  await view.close();
  expect(await revealing).toBe("closed");
});
