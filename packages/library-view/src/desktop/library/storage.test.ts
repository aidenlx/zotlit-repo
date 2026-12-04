import { Effect, Layer } from "effect";
import type { App } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { PluginStub } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  anything,
  objectContaining,
} from "@zotlit/shared/__fixtures__/matchers";

import type { LibraryViewDocument } from "./document.ts";
import {
  DEFAULT_LIBRARY_VIEW_DOCUMENT,
  libraryViewQuery,
  withCardWidth,
  withExpanded,
  withSearch,
} from "./document.ts";
import { LibraryViewStorage } from "./storage.ts";

import { makeLibraryHost } from "#__fixtures__/library.ts";
import { buildSettings } from "#__fixtures__/settings.ts";

const LABELS = {
  papers: "Papers",
};

const STORED = {
  node: {
    kind: "collection",
    library: { type: "personal" },
    path: ["Thesis", "Chapter 2"],
  },
  facets: ["annotated"],
  search: "",
  sort: [{ property: "dateModified", direction: "DESC" }],
  card: { allFields: false, annotations: false },
};

const STORED_EARLIER = {
  ...STORED,
  layout: "table",
  order: ["title", "creators"],
};

let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
});

async function openLibrary() {
  setMockPlatform({ isMacOS: true });
  cleanup.defer(resetMockPlatform);
  const app = stubService<App>("App", {});
  const plugin = new PluginStub(app, {
    __VERSION__: 10,
    "library.document": STORED_EARLIER,
  });
  const settings = cleanup.use(
    await buildSettings({
      plugin,
      migrateLegacy: (raw) => raw,
      migrateV1: (raw) => raw,
      migrateV2: (raw) => raw,
      migrateV3: (raw) => raw,
      migrateV4: (raw) => raw,
      migrateV5: (raw) => raw,
      migrateV6: (raw) => raw,
      migrateV7: (raw) => raw,
      migrateV8: (raw) => raw,
      migrateV9: (raw) => raw,
      migrateV10: (raw) => raw,
    }),
  );
  await settings.bridge.runPromise(settings.loaded);
  const saveData = vi.spyOn(plugin, "saveData");
  const toolbar = { text: null as string | null };
  const host = cleanup.use(
    await makeLibraryHost({
      services: Layer.succeed(PluginSettings, settings),
    }),
  );
  const storage = new LibraryViewStorage(host.registry, () => toolbar.text);
  cleanup.defer(() => storage.close());
  await storage.load();
  toolbar.text = libraryViewQuery(storage.document(), {
    labels: LABELS,
    scope: { mode: "all" },
  }).text;
  return { toolbar, plugin, saveData, storage, registry: host.registry };
}

const KEEP_FAILED = "The Library View could not keep the document";

const saved = (plugin: PluginStub) =>
  (plugin.data as Record<string, unknown>)["library.document"];

it("reads the document that plugin data holds", async () => {
  const { storage } = await openLibrary();
  expect(storage.document()).toEqual<LibraryViewDocument>({
    ...DEFAULT_LIBRARY_VIEW_DOCUMENT,
    sort: [{ property: "dateModified", direction: "DESC" }],
    node: {
      kind: "collection",
      library: { type: "personal" },
      path: ["Thesis", "Chapter 2"],
    },
    facets: ["annotated"],
    expanded: [JSON.stringify(["personal", "Thesis"])],
  });
});

it("writes a toolbar change to the document in plugin data at once", async () => {
  const { toolbar, plugin, storage } = await openLibrary();
  toolbar.text = libraryViewQuery(
    {
      ...storage.document(),
      sort: [{ property: "title", direction: "ASC" }],
    },
    { labels: LABELS, scope: { mode: "all" } },
  ).text;
  await storage.save();
  expect(saved(plugin)).toEqual({
    ...STORED,
    tags: [],
    expanded: [JSON.stringify(["personal", "Thesis"])],
    sort: [{ property: "title", direction: "ASC" }],
  });
  expect(storage.document().sort).toEqual([
    { property: "title", direction: "ASC" },
  ]);
});

it("reports a failed write and accepts the next change", async () => {
  const { saveData, storage } = await openLibrary();
  saveData.mockRejectedValueOnce(new Error("disk full"));
  storage.set((doc) => withSearch(doc, "the change that could not be saved"));
  await expect(storage.save()).rejects.toThrow("disk full");
  expect(storage.document().search).toBe("the change that could not be saved");

  storage.set((doc) => withSearch(doc, "the next change"));
  await expect(storage.save()).resolves.toBeUndefined();
  expect(storage.document().search).toBe("the next change");
});

it("settles a load when the view closes before the saved document is read", async () => {
  const reading = Promise.withResolvers<void>();
  const host = cleanup.use(
    await makeLibraryHost({
      services: Layer.mock(PluginSettings, {
        current: Effect.andThen(
          Effect.sync(() => reading.resolve()),
          Effect.never,
        ),
      }),
    }),
  );
  const storage = new LibraryViewStorage(host.registry, () => null);
  const loading = storage.load();
  await reading.promise;
  storage.close();
  expect(await loading).toBe(false);
  expect(storage.document()).toBe(DEFAULT_LIBRARY_VIEW_DOCUMENT);
});

it("logs a failed save with its message, error and category, and keeps the change", async () => {
  const { saveData, storage } = await openLibrary();
  const logs = captureLogRecords();
  cleanup.defer(logs.release);
  const failure = new Error("disk full");
  saveData.mockRejectedValueOnce(failure);
  await storage.keep("The Library View could not keep the facets", (doc) =>
    withSearch(doc, "kept in the view"),
  );
  expect(storage.document().search).toBe("kept in the view");
  expect(
    logs.records.filter(
      (record) =>
        record.rawMessage === "The Library View could not keep the facets",
    ),
  ).toEqual([
    objectContaining({
      level: "warning",
      category: ["zotlit", "obsidian", "library-view"],
      properties: objectContaining({ error: anything() }),
    }),
  ]);
});

it("writes the changes of one task to disk once, holding the last of them", async () => {
  const { plugin, saveData, storage } = await openLibrary();
  saveData.mockClear();
  const reading = JSON.stringify(["personal", "Reading"]);
  await Promise.all([
    storage.keep(KEEP_FAILED, (doc) =>
      withExpanded(doc, [...doc.expanded, reading]),
    ),
    storage.keep(KEEP_FAILED, (doc) => withSearch(doc, "attention")),
  ]);
  expect(saveData).toHaveBeenCalledTimes(1);
  expect(saved(plugin)).toMatchObject({
    expanded: [JSON.stringify(["personal", "Thesis"]), reading],
    search: "attention",
  });
});

it("writes once more after a write that runs, holding the last change asked for meanwhile", async () => {
  const { plugin, saveData, storage } = await openLibrary();
  saveData.mockClear();
  const disk = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  saveData.mockImplementationOnce(async (data) => {
    started.resolve();
    await disk.promise;
    plugin.data = data;
    written.resolve();
  });
  const first = storage.keep(KEEP_FAILED, (doc) =>
    withSearch(doc, "attention"),
  );
  await started.promise;
  expect(saveData).toHaveBeenCalledTimes(1);
  const rest = [
    storage.keep(KEEP_FAILED, (doc) => withSearch(doc, "attention is")),
    storage.keep(KEEP_FAILED, (doc) => withSearch(doc, "attention is all")),
  ];
  disk.resolve();
  await Promise.all([first, ...rest]);
  expect(saveData).toHaveBeenCalledTimes(2);
  expect(saved(plugin)).toMatchObject({ search: "attention is all" });
});

it("writes the Reading Card's width to disk at once, and drops it on a reset", async () => {
  const { plugin, saveData, storage } = await openLibrary();
  saveData.mockClear();
  await storage.keep(KEEP_FAILED, (doc) => withCardWidth(doc, 456));
  expect(saveData).toHaveBeenCalledTimes(1);
  expect(saved(plugin)).toMatchObject({ cardWidth: 456 });
  await storage.keep(KEEP_FAILED, (doc) => withCardWidth(doc, undefined));
  expect(saveData).toHaveBeenCalledTimes(2);
  expect(saved(plugin)).not.toHaveProperty("cardWidth");
  expect(storage.document()).not.toHaveProperty("cardWidth");
});

it("finishes a write that has started when the view closes", async () => {
  const { plugin, saveData, storage } = await openLibrary();
  saveData.mockClear();
  const disk = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  saveData.mockImplementationOnce(async (data) => {
    started.resolve();
    await disk.promise;
    plugin.data = data;
    written.resolve();
  });
  const saving = storage.keep(KEEP_FAILED, (doc) =>
    withSearch(doc, "attention"),
  );
  await started.promise;
  expect(saveData).toHaveBeenCalledTimes(1);
  storage.close();
  await saving;
  disk.resolve();
  await written.promise;
  expect(saved(plugin)).toMatchObject({ search: "attention" });
});

it("settles a write when the plugin's registry closes under it, as a plugin reload does", async () => {
  const { plugin, saveData, storage, registry } = await openLibrary();
  saveData.mockClear();
  const disk = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  saveData.mockImplementationOnce(async (data) => {
    started.resolve();
    await disk.promise;
    plugin.data = data;
    written.resolve();
  });
  const saving = storage.keep(KEEP_FAILED, (doc) => withSearch(doc, "reload"));
  await started.promise;
  expect(saveData).toHaveBeenCalledTimes(1);
  registry.dispose();
  disk.resolve();
  await expect(saving).resolves.toBeUndefined();
  expect(saved(plugin)).toMatchObject({ search: "reload" });
});

it("settles a write that has not started when the plugin's registry closes", async () => {
  const { storage, registry } = await openLibrary();
  const saving = storage.keep(KEEP_FAILED, (doc) => withSearch(doc, "closed"));
  registry.dispose();
  await expect(saving).resolves.toBeUndefined();
});
