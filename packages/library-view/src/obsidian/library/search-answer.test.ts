// @vitest-environment happy-dom
import { Effect, Layer, Option, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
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
import { layerQueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import {
  DOWNLOADED_COPY,
  layerTestItemLookup,
  onlineStatus,
} from "@zotlit/plugin-services/obsidian/item-lookup/__fixtures__.ts";
import { searchStateAtom } from "@zotlit/plugin-services/obsidian/item-lookup/atoms.ts";
import { searchGuidance } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import { SearchComponent } from "@zotlit/plugin-services/obsidian/item-lookup/search-component.ts";
import type {
  SearchComponentMissing,
  SearchState,
} from "@zotlit/plugin-services/obsidian/item-lookup/search-state.ts";
import { layerLibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import type {
  LibrarySourceView,
  OnlineLibraryStatus,
} from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { layerTestQueryService } from "@zotlit/query-views/__fixtures__/item-query.ts";
import { queryFilesAtQuit } from "@zotlit/query-views/__fixtures__/query-view/quit.ts";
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
import { zoteroRevisionAtom } from "@zotlit/zotero-reads/client/atoms.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { noWorker } from "@zotlit/zotero-reads/client/settle-on-stop.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import type {
  ChangeEvent,
  SearchIndexState,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import {
  READY,
  SearchIndexBuilding,
  SearchIndexIncomplete,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import {
  DEFAULT_LIBRARY_VIEW_DOCUMENT,
  serializeLibraryViewDocument,
} from "./document.ts";
import type { ItemActions } from "./item-actions.ts";
import type { SearchShown } from "./search-model.ts";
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
  {
    search = "",
    listed = Promise.resolve(),
    lookup = {},
  }: {
    search?: string;
    listed?: Promise<void>;
    lookup?: Parameters<typeof layerTestItemLookup>[2];
  } = {},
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
        layerTestItemLookup(readsLayer, scope, lookup),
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
      pdfTexts: Atom.make(null),
      sync: Option.none(),
      setupActions: {
        recovery: { kind: "locate-zotero", locate: Effect.void },
        openSettings: () => {},
        openKeySetting: () => {},
      },
      annotationView: { showItem: Option.none() },
      items: stubService<ItemActions>("ItemActions", {}),
      cardFocus: new QueryCardFocus(app),
      files: queryFilesAtQuit().files,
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
  const shown = () => view.search.shown(view.query.state);
  const answers: (SearchShown | null)[] = [];
  cleanup.defer(
    header.subscribe(() => {
      const now = shown();
      if (JSON.stringify(answers.at(-1)) !== JSON.stringify(now))
        answers.push(now);
    }),
  );
  return {
    view,
    host,
    shown,
    answers,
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

const matches = (count: number): SearchShown => ({
  _tag: "Answered",
  matched: count,
});

it.each(Object.entries(SOURCES))(
  "says the search is loading while %s lists no library yet, and then lists the paper that matches the search left in the box",
  async (_, readsOf) => {
    const listed = Promise.withResolvers<void>();
    cleanup.defer(() => listed.resolve());
    const {
      view,
      shown,
      answers,
      listed: rows,
      answered,
    } = await openLibraryView(readsOf([DUNES, GLACIER]), {
      search: QUERY,
      listed: listed.promise,
    });
    await view.query.settled;
    await vi.waitFor(() => {
      expect(shown()?._tag).toBe("Loading");
    });

    listed.resolve();
    await answered();
    await vi.waitFor(() => {
      expect(shown()).toEqual(matches(1));
    });
    expect(rows()).toEqual([DUNES.key]);
    expect(answers).not.toContainEqual(matches(0));
  },
);

it("says the search is loading while the index of the library is built, and lists the match once it is ready", async () => {
  let index: SearchIndexState = { _tag: "Building", done: 1, total: 2 };
  const announce = testEvent<ChangeEvent>();
  const { view, host, shown, answers, listed, answered } =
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
    expect(shown()).toEqual({
      _tag: "Loading",
      state: { _tag: "Building", done: 1, total: 2 },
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
    expect(shown()).toEqual(matches(1));
  });
  expect(listed()).toEqual([DUNES.key]);
  expect(answers).not.toContainEqual(matches(0));
});

it("says 0 matches for a search of a ready library that no paper matches", async () => {
  const { view, shown, listed, answered } = await openLibraryView(
    localReads([DUNES, GLACIER]),
  );
  view.search.type("moraine");
  await answered();
  await vi.waitFor(() => {
    expect(shown()).toEqual(matches(0));
  });
  expect(listed()).toEqual([]);
});

it("answers the open search again when a sync adds a match, keeping the list, the heading and the selected paper in place until the new answer shows", async () => {
  const library = onlineLibrary([DUNES, GLACIER]);
  const { view, host, shown, answers, listed, answered } =
    await openLibraryView(library.reads, { search: QUERY });
  await answered();
  await vi.waitFor(() => {
    expect(shown()).toEqual(matches(1));
  });
  const [dunes] = view.query.state.getState().results!.records;
  host.registry.set(view.model.selection, { key: dunes!.row.indexedKey });
  const shownLists: (readonly unknown[])[] = [];
  cleanup.defer(
    view.query.state.subscribe(({ results }) => {
      shownLists.push(results?.records ?? []);
    }),
  );
  const answeredBefore = answers.length - 1;

  library.put(SHORELINE);
  await library.reads.bridge.runPromise(library.reads.refresh);
  await answered();
  await vi.waitFor(() => {
    expect(shown()).toEqual(matches(2));
  });
  expect(answers.slice(answeredBefore)).toEqual([matches(1), matches(2)]);
  expect(new Set(listed())).toEqual(new Set([DUNES.key, SHORELINE.key]));
  expect(view.selected).toEqual({ key: dunes!.row.indexedKey });
  expect(shownLists.every((records) => records.length > 0)).toBe(true);
});

it("lists the paper when the list of libraries arrives after the search index is ready, as on a phone", async () => {
  const listed = Promise.withResolvers<void>();
  cleanup.defer(() => listed.resolve());
  const {
    host,
    shown,
    answers,
    listed: rows,
    answered,
  } = await openLibraryView(localReads([DUNES, GLACIER]), {
    search: QUERY,
    listed: listed.promise,
  });
  await untilAtom(
    host.registry,
    searchStateAtom,
    (state) => state._tag === "Ready",
  );
  await untilAtom(
    host.registry,
    zoteroRevisionAtom,
    (revision) => revision > 0,
  );
  await answered();
  expect(shown()?._tag).toBe("Loading");

  listed.resolve();
  await answered();
  await vi.waitFor(() => {
    expect(shown()).toEqual(matches(1));
  });
  expect(rows()).toEqual([DUNES.key]);
  expect(answers).not.toContainEqual(matches(0));
});

function searchIndexAt(initial: SearchIndexState) {
  const index = { state: initial };
  const announce = testEvent<ChangeEvent>();
  const reads = localReads([DUNES, GLACIER], (client) =>
    overridingClient(client, {
      SearchIndexStatus: () => Effect.sync(() => index.state),
      SearchItems: (...args: Parameters<typeof client.SearchItems>) =>
        Effect.suspend(() => {
          switch (index.state._tag) {
            case "Incomplete":
              return Effect.fail(
                SearchIndexIncomplete.make({ message: index.state.problem }),
              );
            case "Unavailable":
              return Effect.fail(
                DbUnavailable.make({ message: index.state.problem }),
              );
            default:
              return client.SearchItems(...args);
          }
        }),
      Changes: () => Stream.merge(client.Changes(), announce.stream),
    }),
  );
  return {
    reads,
    become: (state: SearchIndexState) => {
      index.state = state;
      announce.emit({ _tag: "search-index", state });
    },
  };
}

type Opened = Awaited<ReturnType<typeof openLibraryView>>;

async function expectCannotRun(opened: Opened, waitsOn: SearchState["_tag"]) {
  await untilAtom(opened.host.registry, searchStateAtom, (state) =>
    Boolean(searchGuidance(state)?.action),
  );
  const state = opened.host.registry.get(searchStateAtom);
  expect(state._tag).toBe(waitsOn);
  await opened.answered();
  await vi.waitFor(() => {
    expect(opened.shown()).toEqual({ _tag: "CannotRun", state });
  });
  expect(
    opened.view.contentEl.querySelector("[data-library-header-count] > span"),
  ).toBeNull();
  expect(opened.listed()).toEqual([]);
}

async function expectAnswerWithoutTyping(opened: Opened) {
  await opened.answered();
  await vi.waitFor(() => {
    expect(opened.shown()).toEqual(matches(1));
  });
  expect(opened.listed()).toEqual([DUNES.key]);
  expect(opened.view.search.state.text).toBe(QUERY);
}

it.each([
  ["incomplete", { _tag: "Incomplete", problem: "disk full" }],
  ["unreadable", { _tag: "Unavailable", problem: "database locked" }],
] as const)(
  "names no count and no loading while the search index is %s, shows the reason and its action in the list, and lists the match once the index is ready",
  async (_, state) => {
    const index = searchIndexAt(state);
    const opened = await openLibraryView(index.reads, { search: QUERY });
    await expectCannotRun(opened, state._tag);

    index.become(READY);
    await expectAnswerWithoutTyping(opened);
  },
);

it("names no count and no loading while the search component is missing, and lists the match once the component arrives", async () => {
  let missing: SearchComponentMissing | null = {
    component: "search-tokenizer",
    cause: { kind: "failed", detail: "library load disallowed" },
  };
  const arrived = testEvent<void>();
  const opened = await openLibraryView(localReads([DUNES, GLACIER]), {
    search: QUERY,
    lookup: {
      component: Layer.succeed(
        SearchComponent,
        SearchComponent.of({
          missing: Effect.sync(() => missing),
          changes: arrived.stream,
        }),
      ),
    },
  });
  await expectCannotRun(opened, "ComponentMissing");

  missing = null;
  arrived.emit();
  await expectAnswerWithoutTyping(opened);
});

it("names no count and no loading while the online library is not synced yet, says Loading while its first download runs, and lists the match once the download ends", async () => {
  const viewOf = (status: OnlineLibraryStatus): LibrarySourceView => ({
    selected: "web-api",
    status,
    actions: { syncNow: true, stopSync: false, replace: null, remove: true },
    stop: null,
  });
  const sync = testEvent<LibrarySourceView>();
  const opened = await openLibraryView(localReads([DUNES, GLACIER]), {
    search: QUERY,
    lookup: {
      source: Layer.mock(LibrarySource, {
        active: "web-api",
        kinds: ["file", "web-api"],
        reads: stubService<ZoteroReadsClient>("LibrarySource.reads", {}),
        viewChanges: Stream.concat(
          Stream.make(viewOf(onlineStatus())),
          sync.stream,
        ),
      }),
    },
  });
  await expectCannotRun(opened, "AwaitingCopy");

  sync.emit(viewOf(onlineStatus({ syncing: true, syncId: 1 })));
  await untilAtom(
    opened.host.registry,
    searchStateAtom,
    (state) => state._tag === "AwaitingCopy" && state.syncing,
  );
  await vi.waitFor(() => {
    expect(opened.shown()).toEqual({
      _tag: "Loading",
      state: opened.host.registry.get(searchStateAtom),
    });
  });

  sync.emit(viewOf(onlineStatus(DOWNLOADED_COPY)));
  await expectAnswerWithoutTyping(opened);
});

it("says the search failed and where to look when it ends with an error, with no count, and lists the match when the library changes", async () => {
  let failing = true;
  const announce = testEvent<ChangeEvent>();
  const opened = await openLibraryView(
    localReads([DUNES, GLACIER], (client) =>
      overridingClient(client, {
        SearchItems: (...args: Parameters<typeof client.SearchItems>) =>
          Effect.suspend(() =>
            failing
              ? Effect.fail(
                  noWorker(
                    DbUnavailable.make({
                      message: "the search worker stopped",
                    }),
                  ),
                )
              : client.SearchItems(...args),
          ),
        Changes: () => Stream.merge(client.Changes(), announce.stream),
      }),
    ),
    { search: QUERY },
  );
  await opened.answered();
  await vi.waitFor(() => {
    expect(opened.shown()).toEqual({ _tag: "Failed" });
  });
  expect(
    opened.view.contentEl.querySelector("[data-library-header-count] > span"),
  ).toBeNull();
  expect(opened.answers).not.toContainEqual(matches(0));

  failing = false;
  announce.emit({ _tag: "changed" });
  await expectAnswerWithoutTyping(opened);
});
