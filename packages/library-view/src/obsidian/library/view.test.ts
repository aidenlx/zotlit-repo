import type { WelcomeHostOptions } from "#__fixtures__/welcome.ts";
// @vitest-environment happy-dom
import type { SetupActions } from "#desktop/welcome/setup-actions.ts";
import { Effect, Layer, Option, Stream } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { Menu as ObsidianMenu, Scope } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { PluginStub } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import {
  Menu,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type {
  LibrarySync,
  SyncActionView,
} from "@zotlit/plugin-services/obsidian/library-source/sync-action.ts";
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
    sync = Option.none(),
    openKeySetting = () => {},
    items = stubService<ItemActions>("ItemActions", {}),
    ...options
  }: WelcomeHostOptions & {
    withWelcome?: boolean;
    sync?: Option.Option<LibrarySync>;
    openKeySetting?: () => void;
    items?: ItemActions;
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
      sync,
      setupActions: {
        recovery: { kind: "locate-zotero", locate: Effect.void },
        openSettings: () => {},
        openKeySetting,
      },
      annotationView: { showItem: Option.none() },
      items,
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
                overflowed: undefined,
                matchedCount: 0,
                returnedCount: 0,
                warnings: [],
                search: undefined,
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
    overflowed: undefined,
    matchedCount: 2,
    returnedCount: 2,
    warnings: [],
    search: undefined,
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

const PAPERS = {
  kind: "result",
  result: stubService<QueryViewResult>("QueryViewResult", {
    rows: [
      {
        indexedKey: "1:ABCD2345",
        values: { title: "Attention", "attachments[].fileType": ["pdf"] },
      },
      {
        indexedKey: "1:BCDE3456",
        values: { title: "Transformers", "attachments[].fileType": ["pdf"] },
      },
    ],
    groups: undefined,
    formulaDiagnostics: undefined,
    truncated: false,
    overflowed: undefined,
    matchedCount: 2,
    returnedCount: 2,
    warnings: [],
    search: undefined,
    libraries: [],
  }),
} as const;

type Layout = "phone" | "tablet" | "desktop";

async function openWithCardClosed(layout: Layout, items?: ItemActions) {
  const isMobile = layout !== "desktop";
  setMockPlatform({ isMobile, isMacOS: !isMobile });
  cleanup.defer(resetMockPlatform);
  if (layout === "phone") {
    const below = document.head.createEl("style", {
      text: "[data-library-card-resizer] { display: none; }",
    });
    cleanup.defer(() => below.remove());
  }
  const openPdf = vi.fn();
  const opened = await openView(
    Layer.merge(
      libraryScopeLayer(),
      Layer.mock(QueryService, { run: () => Effect.succeed(PAPERS) }),
    ),
    {
      withWelcome: false,
      items: items ?? stubService<ItemActions>("ItemActions", { openPdf }),
    },
  );
  cleanup.defer(() => opened.view.close());
  document.body.append(opened.view.contentEl);
  cleanup.defer(() => opened.view.contentEl.remove());
  await opened.view.onOpen();
  opened.view.card.host.close();
  const card = opened.view.contentEl.querySelector<HTMLElement>(
    "[data-library-card]",
  );
  if (!card) throw new Error("The Library View has no Reading Card");
  const stored = () =>
    (opened.plugin.data as { "library.document"?: object })["library.document"];
  return { ...opened, card, rows: opened.view.query.rows!, openPdf, stored };
}

const TAP = () => new MouseEvent("click");

it("on a phone, where the Reading Card lies under the list, shows the card of a paper tapped while the card is closed, and keeps the card open", async () => {
  const { view, card, rows, stored } = await openWithCardClosed("phone");
  expect(card.hidden).toBe(true);
  rows.click("1:ABCD2345", TAP());
  expect({ selected: view.selected.key, hidden: card.hidden }).toEqual({
    selected: "1:ABCD2345",
    hidden: false,
  });
  await vi.waitFor(() => {
    expect(stored()).toBeDefined();
    expect(stored()).not.toHaveProperty("cardClosed");
  });
});

it("on a tablet, where the Reading Card lies beside the list, only selects a paper tapped while the card is closed, and the card stays closed", async () => {
  const { view, card, rows, stored } = await openWithCardClosed("tablet");
  await vi.waitFor(() => expect(stored()).toHaveProperty("cardClosed", true));
  rows.click("1:ABCD2345", TAP());
  expect({ selected: view.selected.key, hidden: card.hidden }).toEqual({
    selected: "1:ABCD2345",
    hidden: true,
  });
  expect(stored()).toHaveProperty("cardClosed", true);
});

it("on desktop, selects a paper clicked while the Reading Card is closed and keeps the card closed, and the PDF mark takes no tap of its own", async () => {
  const { view, card, rows } = await openWithCardClosed("desktop");
  rows.click("1:ABCD2345", TAP());
  expect({
    selected: view.selected.key,
    hidden: card.hidden,
    pdfMark: rows.pdfMark,
  }).toEqual({ selected: "1:ABCD2345", hidden: true, pdfMark: undefined });
});

async function pdfMarkOf(view: LibraryView, key: string) {
  const mark = await vi.waitFor(() => {
    const found = view.contentEl.querySelector<HTMLElement>(
      `[data-query-item-row="${key}"] [data-query-papers-open-pdf]`,
    );
    if (!found) throw new Error(`The row ${key} shows no PDF mark`);
    return found;
  });
  vi.spyOn(mark, "getBoundingClientRect").mockReturnValue(
    new DOMRect(241, 244, 44, 44),
  );
  return mark;
}

function tapAt(target: HTMLElement, pressed: number, clicked: number) {
  target.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      clientX: pressed,
      clientY: 266,
    }),
  );
  target.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      detail: 1,
      clientX: clicked,
      clientY: 266,
    }),
  );
}

it.each(["phone", "tablet"] as const)(
  "on a %s, a tap inside a paper's PDF mark opens its PDF once, and the Reading Card and the selection stay as they were",
  async (layout) => {
    const { view, card, rows, openPdf } = await openWithCardClosed(layout);
    rows.select("1:BCDE3456");
    const mark = await pdfMarkOf(view, "1:ABCD2345");
    tapAt(mark, 243, 243);
    expect({
      opened: openPdf.mock.calls,
      selected: view.selected.key,
      hidden: card.hidden,
    }).toEqual({
      opened: [["1:ABCD2345", false]],
      selected: "1:BCDE3456",
      hidden: true,
    });
  },
);

it("on a phone, Enter on a focused PDF mark opens the PDF of its paper", async () => {
  const { view, openPdf } = await openWithCardClosed("phone");
  const mark = await pdfMarkOf(view, "1:ABCD2345");
  mark.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  expect(openPdf.mock.calls).toEqual([["1:ABCD2345", false]]);
});

it("on a phone, a tap 6 px beside the PDF mark that the WebView moved onto the mark is a tap on the row: it shows the card and opens no PDF", async () => {
  const { view, card, openPdf } = await openWithCardClosed("phone");
  const mark = await pdfMarkOf(view, "1:ABCD2345");
  tapAt(mark, 235, 243);
  expect({
    opened: openPdf.mock.calls,
    selected: view.selected.key,
    hidden: card.hidden,
  }).toEqual({ opened: [], selected: "1:ABCD2345", hidden: false });
});

type Gesture =
  | "tap"
  | "long press"
  | "long press that scrolls"
  | "tap that ends outside the row"
  | "right click"
  | "context-menu key";

type Place = "title" | "PDF mark" | "6 px beside the PDF mark";

type Shown = "nothing" | "card" | "PDF" | "row menu";

const INSIDE = 263;
const BESIDE = 235;
const MOVED_ONTO_MARK = 243;

function perform(
  gesture: Gesture,
  place: Place,
  { title, mark }: { title: HTMLElement; mark: HTMLElement },
) {
  const pressed = place === "6 px beside the PDF mark" ? BESIDE : INSIDE;
  const moved = place === "6 px beside the PDF mark" ? MOVED_ONTO_MARK : INSIDE;
  const touched = place === "title" ? title : mark;
  const at = (x: number) => ({
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: 266,
  });
  const press = (target: HTMLElement, init: PointerEventInit = {}) =>
    target.dispatchEvent(
      new PointerEvent("pointerdown", { ...at(pressed), ...init }),
    );
  switch (gesture) {
    case "tap":
      press(touched);
      touched.dispatchEvent(
        new MouseEvent("click", { ...at(moved), detail: 1 }),
      );
      return;
    case "long press":
      press(touched);
      touched.dispatchEvent(new MouseEvent("contextmenu", at(moved)));
      return;
    case "long press that scrolls":
      press(touched);
      touched.dispatchEvent(new PointerEvent("pointercancel", at(pressed)));
      return;
    case "tap that ends outside the row":
      press(touched);
      touched.dispatchEvent(new PointerEvent("pointerup", at(pressed)));
      return;
    case "right click": {
      const clicked =
        place === "6 px beside the PDF mark" ? mark.parentElement! : touched;
      press(clicked, { button: 2, pointerType: "mouse" });
      clicked.dispatchEvent(
        new MouseEvent("contextmenu", { ...at(pressed), button: 2 }),
      );
      return;
    }
    case "context-menu key": {
      const focused =
        place === "title"
          ? title.closest<HTMLElement>("[data-query-item-row]")!
          : mark;
      focused.dispatchEvent(new MouseEvent("contextmenu", at(0)));
    }
  }
}

const ROW_MENU = ["row menu", "1:ABCD2345"] as const;
const NOTHING = ["nothing", "1:BCDE3456"] as const;
const PLACES = ["title", "PDF mark", "6 px beside the PDF mark"] as const;
const everywhere = (answer: readonly [Shown, string]) =>
  Object.fromEntries(PLACES.map((place) => [place, answer]));

const GESTURE_TABLE: Record<
  "phone" | "tablet",
  Partial<Record<Gesture, Partial<Record<Place, readonly [Shown, string]>>>>
> = {
  phone: {
    tap: {
      title: ["card", "1:ABCD2345"],
      "PDF mark": ["PDF", "1:BCDE3456"],
      "6 px beside the PDF mark": ["card", "1:ABCD2345"],
    },
    "long press": everywhere(ROW_MENU),
    "long press that scrolls": everywhere(NOTHING),
    "tap that ends outside the row": everywhere(NOTHING),
  },
  tablet: {
    tap: {
      title: ["nothing", "1:ABCD2345"],
      "PDF mark": ["PDF", "1:BCDE3456"],
      "6 px beside the PDF mark": ["nothing", "1:ABCD2345"],
    },
    "long press": everywhere(ROW_MENU),
    "long press that scrolls": everywhere(NOTHING),
    "tap that ends outside the row": everywhere(NOTHING),
    "right click": everywhere(ROW_MENU),
    "context-menu key": { title: ROW_MENU, "PDF mark": ROW_MENU },
  },
};

it.each(
  Object.entries(GESTURE_TABLE).flatMap(([layout, gestures]) =>
    Object.entries(gestures).flatMap(([gesture, places]) =>
      Object.entries(places).map(([place, [shows, selected]]) => ({
        layout: layout as "phone" | "tablet",
        gesture: gesture as Gesture,
        place: place as Place,
        shows,
        selected,
      })),
    ),
  ),
)(
  "on a $layout with the card closed and another paper selected, a $gesture on the $place shows $shows and leaves $selected selected",
  async ({ layout, gesture, place, shows, selected }) => {
    const { view, card, rows, openPdf } = await openWithCardClosed(layout);
    rows.select("1:BCDE3456");
    const mark = await pdfMarkOf(view, "1:ABCD2345");
    const title = view.contentEl.querySelector<HTMLElement>(
      '[data-query-item-row="1:ABCD2345"] [data-query-papers-title]',
    )!;
    Menu.instances.length = 0;
    perform(gesture, place, { title, mark });
    const menus = Menu.instances.filter((menu) => menu.mouseEvent !== null);
    const seen: Shown[] = [
      ...(menus.length > 0 ? (["row menu"] as const) : []),
      ...(openPdf.mock.calls.length > 0 ? (["PDF"] as const) : []),
      ...(card.hidden === false ? (["card"] as const) : []),
    ];
    expect({
      shows: seen.length === 0 ? ["nothing"] : seen,
      selected: view.selected.key,
      opened: openPdf.mock.calls,
    }).toEqual({
      shows: [shows],
      selected,
      opened: shows === "PDF" ? [["1:ABCD2345", false]] : [],
    });
    menus[0]?.items.find((item) => item.title === "Open PDF")?.click();
    expect(openPdf.mock.calls, "Open PDF of the menu shown").toEqual(
      shows === "PDF" || shows === "row menu" ? [["1:ABCD2345", false]] : [],
    );
  },
);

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

it("adds the sync action before the others, so that it sits next to More options, with the verb and the status in its label", async () => {
  const { actions, action, menuEntry } = await openWithSync(UP_TO_DATE);
  expect(actions[0]).toBe(action);
  expect(action.dataset.icon).toBe("refresh-cw");
  expect(action.getAttribute("aria-disabled")).toBe("false");
  const entry = menuEntry();
  expect(entry).toMatchObject({ section: "action", disabled: false });
  expect(entry?.title).toContain(UP_TO_DATE.title);
  expect(entry?.title).toContain(UP_TO_DATE.status);
});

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

it("shows the progress of a running sync on the line under the heading, and takes it away when the sync ends", async () => {
  const ended = Promise.withResolvers<void>();
  const downloading = "Downloading items and collections: 0 of 3…";
  const { view } = await openWithSync(
    { ...UP_TO_DATE, status: downloading, tap: null, running: true },
    {
      later: Stream.concat(
        Stream.fromEffect(
          Effect.as(
            Effect.promise(() => ended.promise),
            UP_TO_DATE,
          ),
        ),
        Stream.never,
      ),
    },
  );
  const progress = () =>
    view.contentEl.querySelector(
      "[data-library-heading] [data-library-sync-progress]",
    )?.textContent ?? null;
  await vi.waitFor(() => {
    expect(progress()).toBe(downloading);
  });
  ended.resolve();
  await vi.waitFor(() => {
    expect(progress()).toBeNull();
  });
});

it("opens the Zotero API key in the settings from the sync action where no key is set", async () => {
  const openKeySetting = vi.fn();
  const { action, menuEntry } = await openWithSync(
    {
      title: "Add Zotero API key",
      status: "Select the secret.",
      tap: "open-settings",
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

it("marks the sync action when the last sync ended with a problem", async () => {
  const { action } = await openWithSync({ ...UP_TO_DATE, problem: true });
  expect(action.hasAttribute("data-problem")).toBe(true);
});

it("has no sync action where the host gives none", async () => {
  const { view } = await openWithList(Effect.succeed(LIST_ROWS));
  const addAction = vi.spyOn(view, "addAction");
  await view.onOpen();
  expect(addAction).not.toHaveBeenCalled();
  expect(paneMenu(view).items).toEqual([]);
});
