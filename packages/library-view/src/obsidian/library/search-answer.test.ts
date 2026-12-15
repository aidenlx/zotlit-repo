// @vitest-environment happy-dom
import { Effect, Layer, Option, Stream } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { Scope } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { PluginStub } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { layerQueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import { layerTestItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/__fixtures__.ts";
import { searchStateAtom } from "@zotlit/plugin-services/obsidian/item-lookup/atoms.ts";
import { layerLibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { layerTestQueryService } from "@zotlit/query-views/__fixtures__/item-query.ts";
import { queryJobRunner } from "@zotlit/query-views/desktop/item-query/job.ts";
import { QueryCardFocus } from "@zotlit/query-views/obsidian/query-view/card-focus.ts";
import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import { newApiKey } from "@zotlit/web-library/fake-zotero-api/scenario";
import {
  inProcessReadsService,
  memoryOpener,
  seedWorksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { InProcessReadsOptions } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { overridingClient } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import type { TestReads } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { webApiReadsService } from "@zotlit/zotero-reads/__fixtures__/web-api-reads.ts";
import { FAKE_API_URL } from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ChangeEvent,
  SearchIndexState,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import {
  READY,
  SearchIndexBuilding,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import {
  DEFAULT_LIBRARY_VIEW_DOCUMENT,
  serializeLibraryViewDocument,
} from "./document.ts";
import type { ItemActions } from "./item-actions.ts";
import type { LibraryViewDeps } from "./view.ts";
import { LibraryView } from "./view.ts";

import { makeLibraryHost } from "#__fixtures__/library.ts";
import { buildSettings } from "#__fixtures__/settings.ts";
import { untilAtom } from "#__fixtures__/welcome.ts";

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

interface Paper {
  readonly key: string;
  readonly title: string;
}

const DUNES = { key: "ZEPH2345", title: "Zephyrine dunes after the storm" };
const GLACIER = { key: "GLAC3456", title: "Glacier retreat survey" };
const SHORELINE = { key: "ZEPH4567", title: "Zephyrine shoreline survey" };
const QUERY = "zephyrine";

function localReads(
  papers: readonly Paper[],
  wrap?: InProcessReadsOptions["wrap"],
): TestReads {
  return inProcessReadsService(
    memoryOpener(() =>
      seedWorksSql(papers.map((paper, i) => ({ ...paper, itemID: i + 1 }))),
    ).open,
    { handlers: { queryJobs: queryJobRunner }, ...(wrap && { wrap }) },
  );
}

function onlineLibrary(papers: readonly Paper[]) {
  const api = new FakeZoteroApi({
    userID: 7_700_103,
    username: "reader",
    baseUrl: FAKE_API_URL,
  });
  const put = ({ key, title }: Paper) =>
    api.user.putItem({
      key,
      itemType: "journalArticle",
      title,
      creators: [],
      tags: [],
      collections: [],
      relations: {},
      dateAdded: "2026-12-01T10:00:00Z",
      dateModified: "2026-12-01T10:00:00Z",
    });
  for (const paper of papers) put(paper);
  const key = newApiKey();
  api.addKey(key, READ_ALL_ACCESS);
  const reads = webApiReadsService(
    {
      api,
      key,
      fetch: async (url, init) => api.handle(new Request(url, init)),
    },
    { queryJobs: makeQueryJobRunner({ meter: {} }) },
  );
  return { reads, put };
}

const SOURCES = {
  "the local library": (papers: readonly Paper[]) => localReads(papers),
  "the online library": (papers: readonly Paper[]) =>
    onlineLibrary(papers).reads,
};

async function openLibraryView(
  reads: TestReads,
  { search = "", listed = Promise.resolve() } = {},
) {
  cleanup.defer(() => reads[Symbol.asyncDispose]());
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
  const plugin = new PluginStub(app, {
    __VERSION__: 11,
    "library.document": serializeLibraryViewDocument({
      ...DEFAULT_LIBRARY_VIEW_DOCUMENT,
      node: { kind: "library", library: { type: "personal" } },
      search,
    }),
  });
  const settings = cleanup.use(await buildSettings({ plugin }));
  await settings.bridge.runPromise(settings.loaded);
  const readsLayer = Layer.succeed(ZoteroReads, reads);
  const scope = layerLibraryScope.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerQueryClients,
        Layer.succeed(PluginSettings, settings),
        Layer.succeed(ZoteroReads, {
          ...reads,
          reads: {
            ...reads.reads,
            Libraries: ((...args: Parameters<typeof reads.reads.Libraries>) =>
              Effect.andThen(
                Effect.promise(() => listed),
                reads.reads.Libraries(...args),
              )) as typeof reads.reads.Libraries,
          },
        }),
      ),
    ),
  );
  const host = cleanup.use(
    await makeLibraryHost({
      services: Layer.mergeAll(
        Layer.succeed(PluginSettings, settings),
        readsLayer,
        scope,
        layerTestItemLookup(readsLayer, scope),
        layerTestQueryService({
          reads: reads.reads,
          source: {
            sourceId: "library-view-search",
            databasePath: "/Zotero/zotero.sqlite",
            dataDir: "/Zotero",
            baseAttachmentPath: null,
          },
        }),
      ),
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
      welcome: Option.none(),
      onDevice: Option.none(),
      sync: Option.none(),
      setupActions: {
        recovery: { kind: "locate-zotero", locate: Effect.void },
        openSettings: () => {},
        openKeySetting: () => {},
      },
      annotationView: { showItem: Option.none() },
      items: stubService<ItemActions>("ItemActions", {}),
      cardFocus: new QueryCardFocus(app),
      opener: stubService<LibraryViewDeps["opener"]>("Opener", {}),
      literatureNotes: stubService<LibraryViewDeps["literatureNotes"]>(
        "LiteratureNotes",
        {
          on: () => () => {},
          propertyNames: () => [],
          find: () => null,
          canCreate: false,
        },
      ),
    }),
  );
  setMockPlatform({ isMacOS: true });
  cleanup.defer(resetMockPlatform);
  document.body.append(view.contentEl);
  cleanup.defer(() => view.contentEl.remove());
  view.load();
  cleanup.defer(() => view.close());
  await view.onOpen();
  const header = view.search.header(view.query.state);
  const headings: (string | null)[] = [];
  cleanup.defer(
    header.subscribe(() => {
      const title = header.title();
      if (headings.at(-1) !== title) headings.push(title);
    }),
  );
  return {
    view,
    host,
    heading: () =>
      view.contentEl.querySelector("[data-library-header]")?.textContent ??
      null,
    headings,
    empty: () =>
      view.contentEl.querySelector("[data-library-empty]")?.textContent ?? null,
    listed: () =>
      (view.query.state.getState().results?.records ?? []).map(({ row }) =>
        row.indexedKey.split(":").at(-1),
      ),
    answered: async () => {
      await view.searched;
      await view.query.settled;
    },
  };
}

const matches = (count: number) =>
  m.library_view_heading_search({ count, query: QUERY });

it.each(Object.entries(SOURCES))(
  "says the search is loading while %s lists no library yet, and then lists the paper that matches the search left in the box",
  async (_, readsOf) => {
    const listed = Promise.withResolvers<void>();
    cleanup.defer(() => listed.resolve());
    const {
      view,
      heading,
      headings,
      empty,
      listed: rows,
      answered,
    } = await openLibraryView(readsOf([DUNES, GLACIER]), {
      search: QUERY,
      listed: listed.promise,
    });
    await view.query.settled;
    await vi.waitFor(() => {
      expect({ heading: heading(), list: empty() }).toEqual({
        heading: m.query_view_loading(),
        list: m.query_view_loading(),
      });
    });

    listed.resolve();
    await answered();
    await vi.waitFor(() => {
      expect(heading()).toBe(matches(1));
    });
    expect(rows()).toEqual([DUNES.key]);
    expect(headings).not.toContain(matches(0));
  },
);

it("says the search is loading while the index of the library is built, and lists the match once it is ready", async () => {
  let index: SearchIndexState = { _tag: "Building", done: 1, total: 2 };
  const announce = testEvent<ChangeEvent>();
  const { view, host, heading, headings, empty, listed, answered } =
    await openLibraryView(
      localReads([DUNES, GLACIER], (client) =>
        overridingClient(client, {
          SearchIndexStatus: () => Effect.sync(() => index),
          SearchItems: (...args: Parameters<typeof client.SearchItems>) =>
            Effect.suspend(() =>
              index._tag === "Building"
                ? Effect.fail(SearchIndexBuilding.make({ done: 1, total: 2 }))
                : client.SearchItems(...args),
            ),
          Changes: () => Stream.merge(client.Changes(), announce.stream),
        }),
      ),
    );
  await untilAtom(
    host.registry,
    searchStateAtom,
    (state) => state._tag === "Building",
  );
  view.search.type(QUERY);
  await answered();
  await vi.waitFor(() => {
    expect({ heading: heading(), list: empty() }).toEqual({
      heading: m.query_view_loading(),
      list: m.item_search_index_building({ done: 1, total: 2 }),
    });
  });

  index = READY;
  announce.emit({ _tag: "search-index", state: READY });
  await untilAtom(
    host.registry,
    searchStateAtom,
    (state) => state._tag === "Ready",
  );
  await answered();
  await vi.waitFor(() => {
    expect(heading()).toBe(matches(1));
  });
  expect(listed()).toEqual([DUNES.key]);
  expect(headings).not.toContain(matches(0));
});

it("says 0 matches for a search of a ready library that no paper matches", async () => {
  const { view, heading, empty, answered } = await openLibraryView(
    localReads([DUNES, GLACIER]),
  );
  view.search.type("moraine");
  await answered();
  await vi.waitFor(() => {
    expect({ heading: heading(), list: empty() }).toEqual({
      heading: m.library_view_heading_search({ count: 0, query: "moraine" }),
      list: m.library_view_empty_search_widen(),
    });
  });
});

it("answers the open search again when a sync adds a match, keeping the list, the heading and the selected paper in place until the new answer shows", async () => {
  const library = onlineLibrary([DUNES, GLACIER]);
  const { view, host, heading, headings, listed, answered } =
    await openLibraryView(library.reads, { search: QUERY });
  await answered();
  await vi.waitFor(() => {
    expect(heading()).toBe(matches(1));
  });
  const [dunes] = view.query.state.getState().results!.records;
  host.registry.set(view.model.selection, { key: dunes!.row.indexedKey });
  const shownLists: (readonly unknown[])[] = [];
  cleanup.defer(
    view.query.state.subscribe(({ results }) => {
      shownLists.push(results?.records ?? []);
    }),
  );
  const answeredBefore = headings.length - 1;

  library.put(SHORELINE);
  await library.reads.bridge.runPromise(library.reads.refresh);
  await answered();
  await vi.waitFor(() => {
    expect(heading()).toBe(matches(2));
  });
  expect(headings.slice(answeredBefore)).toEqual([matches(1), matches(2)]);
  expect(new Set(listed())).toEqual(new Set([DUNES.key, SHORELINE.key]));
  expect(view.selected).toEqual({ key: dunes!.row.indexedKey });
  expect(shownLists.every((records) => records.length > 0)).toBe(true);
});
