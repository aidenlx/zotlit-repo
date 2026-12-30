import type {
  QueryViewOutcome,
  QueryViewRequest,
} from "#worker/item-query/query-view.ts";
// @vitest-environment happy-dom
import { Effect, Layer, Stream } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { Scope, debounce } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { ANNOT_PATHS } from "@zotlit/annotations/__fixtures__/annot-view/host.ts";
import {
  record,
  repository,
} from "@zotlit/annotations/__fixtures__/annot-view/layout.ts";
import { patchCards } from "@zotlit/annotations/obsidian/annot-view/model.ts";
import type { AnnotState } from "@zotlit/annotations/obsidian/annot-view/state.ts";
import type { AnnotationList } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import type { AnnotViewAttachment } from "@zotlit/db";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { readsAnswering } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";

import type { AnnotViewDeps } from "./view.tsx";
import { AnnotationView } from "./view.tsx";

import { untilAtom } from "#__fixtures__/atom-until.ts";
import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  vi.useRealTimers();
  resetMockPlatform();
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
});

const attachment = (indexedKey: string): AnnotViewAttachment => ({
  itemID: 1,
  indexedKey,
  path: null,
  annotCount: 1,
});

const ITEM_A = "ITEMAAAA";
const ITEM_B = "ITEMBBBB";

const ATTACHMENTS: Record<string, AnnotViewAttachment[]> = {
  [ITEM_A]: [attachment("PDFAAAA1"), attachment("PDFAAAA2")],
  [ITEM_B]: [attachment("PDFBBBB1")],
};

function cardsOf(
  attachmentKey: string,
  keys: readonly string[],
  tags: Readonly<Record<string, readonly string[]>> = {},
): QueryViewOutcome {
  return {
    kind: "result",
    result: {
      libraries: [{ type: "personal" }],
      query: { filter: null, fields: [], sort: [], limit: null },
      returnedCount: keys.length,
      matchedCount: keys.length,
      truncated: false,
      warnings: [],
      rows: keys.map((indexedKey) => ({
        indexedKey,
        attachmentIndexedKey: attachmentKey,
        values: { tags: tags[indexedKey] ?? [] },
      })),
    },
  };
}

const oneCardOf = (attachmentKey: string) =>
  cardsOf(attachmentKey, [cardOf(attachmentKey)]);

const cardOf = (attachmentKey: string) => `CARD${attachmentKey.slice(-4)}`;

class OpenedAnnotationView extends AnnotationView {
  override containerEl = document.createElement("div");

  override onOpen(): Promise<void> {
    return super.onOpen();
  }
}

const layerRepository = (service: AnnotationRepository["Service"]) =>
  Layer.mergeAll(
    Layer.mock(ZoteroPref, {
      current: Effect.succeed(ANNOT_PATHS),
      changes: Stream.succeed(ANNOT_PATHS),
    }),
    Layer.mock(AnnotationRepository, service),
  );

const listOf = (
  attachmentKey: string,
  keys: readonly string[],
): AnnotationList => ({
  source: { kind: "zotero-local-api", serverID: "SERVER00000A" },
  annotations: keys.map((key) => record(key, attachmentKey, "text")),
});

const layerCards = (cardsRead: (attachmentKey: string) => Promise<void>) =>
  layerRepository({
    ...repository().api,
    read: (attachmentKey) =>
      Effect.promise(async () => {
        await cardsRead(attachmentKey);
        return listOf(attachmentKey, [cardOf(attachmentKey)]);
      }),
  });

async function openView({
  attachments = ATTACHMENTS,
  reading = {},
  cardsRead,
  library,
}: {
  attachments?: Record<string, AnnotViewAttachment[]>;
  reading?: Record<string, Promise<void>>;
  cardsRead?: (attachmentKey: string) => Promise<void>;
  library?: {
    repository: AnnotationRepository["Service"];
    run: (request: QueryViewRequest) => QueryViewOutcome;
  };
} = {}) {
  setMockPlatform({ isMacOS: false });
  const zotero = testEvent<ZoteroReadsEvent>();
  let reads = 0;
  const context = await Effect.runPromise(
    Layer.build(
      Layer.mergeAll(
        layerUnreadViewServices,
        Layer.mock(QueryService, {
          run: (request) =>
            Effect.sync(
              () =>
                library?.run(request) ??
                (cardsRead && request.context?.attachment
                  ? oneCardOf(request.context.attachment)
                  : { kind: "cancelled" }),
            ),
        }),
        ...(cardsRead ? [layerCards(cardsRead)] : []),
        ...(library ? [layerRepository(library.repository)] : []),
        Layer.mock(ZoteroReads, {
          changes: Stream.make({
            state: "ready" as const,
            error: null,
            moved: false,
            dbFileMissing: false,
            activeReadMode: null,
          }),
          events: zotero.stream,
          reads: readsAnswering({
            AnnotViewAttachments: ({ key }) =>
              Effect.promise(async () => {
                reads += 1;
                await reading[key];
                return attachments[key] ?? [];
              }),
            ItemsByIndexedKeys: () => Effect.succeed(new Map()),
          }),
        }),
      ) as Layer.Layer<ViewServices>,
    ).pipe(Effect.scoped),
  );
  const registry = makeViewRegistry(context, { idleTTL: 0 });
  cleanup.defer(() => registry.dispose());
  const storage = new Map<string, unknown>();
  const app = stubService<App>("App", {
    scope: new Scope(),
    workspace: stubService<App["workspace"]>("Workspace", {
      getMostRecentLeaf: () => null,
      getActiveFile: () => null,
      requestSaveLayout: debounce(() => Promise.resolve()),
      on: () => ({}),
    }),
    loadLocalStorage: (key: string) => storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => {
      storage.set(key, value);
    },
  });
  const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
    updateHeader() {},
  });
  Object.defineProperty(leaf, "app", { value: app });
  const view = new OpenedAnnotationView(
    leaf,
    stubService<AnnotViewDeps>("AnnotViewDeps", {
      app,
      registry,
      bridge: { runSync: Effect.runSync },
      literatureNotes: stubService<AnnotViewDeps["literatureNotes"]>(
        "LiteratureNotes",
        { on: () => () => {}, propertyNames: () => [], find: () => null },
      ),
      opener: stubService<AnnotViewDeps["opener"]>("Opener", {}),
    }),
  );
  view.load();
  await view.onOpen();
  cleanup.defer(async () => {
    await view.close();
    await view.read;
  });
  const until = (holds: (state: AnnotState) => boolean) =>
    untilAtom(registry, view.model.cards, holds);
  const choose = (patch: Partial<AnnotState>) =>
    registry.update(view.model.cards, patchCards(patch));
  const memoryOf = (itemKey: string) =>
    new Map([...storage].filter(([key]) => key.endsWith(itemKey)));
  const zoteroChanged = async () => {
    await zotero.whenSubscribers((count) => count > 0);
    const before = reads;
    zotero.emit({ _tag: "changed" });
    await vi.waitFor(() => expect(reads).toBe(before + 1));
    await view.read;
  };
  return { view, until, choose, memoryOf, zoteroChanged };
}

async function openOnItemA(options?: Parameters<typeof openView>[0]) {
  const opened = await openView(options);
  const { view, until, choose, memoryOf } = opened;
  view.pinItem(ITEM_A);
  await until((s) => s.itemKey === ITEM_A && s.selectedAttachmentKey !== null);
  choose({ selectedAttachmentKey: "PDFAAAA2" });
  choose({ selectedColors: ["#ff6666"] });
  const remembered = memoryOf(ITEM_A);
  expect(
    [...remembered.values()],
    "the view remembers both choices for Item A",
  ).toEqual(["PDFAAAA2", JSON.stringify({ colors: ["#ff6666"], tags: [] })]);
  return { ...opened, remembered };
}

it("keeps the choices of an Item when the next Item's Attachments arrive after the loading delay", async () => {
  const slow = Promise.withResolvers<void>();
  const { view, until, memoryOf, remembered } = await openOnItemA({
    reading: { [ITEM_B]: slow.promise },
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  view.pinItem(ITEM_B);
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
  slow.resolve();
  await until((s) => s.itemKey === ITEM_B && s.selectedAttachmentKey !== null);
  expect(memoryOf(ITEM_A), "Item A keeps its own choices").toEqual(remembered);
});

it("keeps the choices of an Item when the next Item has no Attachments", async () => {
  const { view, until, memoryOf, remembered } = await openOnItemA({
    attachments: { ...ATTACHMENTS, [ITEM_B]: [] },
  });
  view.pinItem(ITEM_B);
  await until((s) => s.itemKey === ITEM_B);
  expect(memoryOf(ITEM_A), "Item A keeps its own choices").toEqual(remembered);
});

it("keeps the choices of an Item when the view stops following it", async () => {
  const { view, until, memoryOf, remembered } = await openOnItemA();
  view.gestures!.onUnpin();
  await until((s) => s.itemKey === null);
  expect(memoryOf(ITEM_A), "Item A keeps its own choices").toEqual(remembered);
});

it("keeps the choices of an Item that Zotero changed while it was shown", async () => {
  const { view, until, memoryOf, remembered, zoteroChanged } =
    await openOnItemA();
  await zoteroChanged();
  view.pinItem(ITEM_B);
  await until((s) => s.itemKey === ITEM_B && s.selectedAttachmentKey !== null);
  expect(memoryOf(ITEM_A), "Item A keeps its own choices").toEqual(remembered);
});

it("remembers a choice made on the next Item for that Item only", async () => {
  const { view, until, choose, memoryOf, remembered } = await openOnItemA();
  view.pinItem(ITEM_B);
  await until((s) => s.itemKey === ITEM_B && s.selectedAttachmentKey !== null);
  choose({ selectedColors: ["#5fb236"] });
  expect(memoryOf(ITEM_A), "Item A keeps its own choices").toEqual(remembered);
  expect(memoryOf(ITEM_B).get(`zotlit-annot-filter-${ITEM_B}`)).toBe(
    JSON.stringify({ colors: ["#5fb236"], tags: [] }),
  );
});

it("keeps the remembered choices of the next Item when the view leaves an Item with a color choice", async () => {
  const { view, until, choose, memoryOf, remembered } = await openOnItemA();
  view.pinItem(ITEM_B);
  await until((s) => s.itemKey === ITEM_B && s.selectedAttachmentKey !== null);
  choose({ selectedColors: ["#5fb236"] });
  view.pinItem(ITEM_A);
  await until((s) => s.itemKey === ITEM_A && s.selectedAttachmentKey !== null);
  await view.read;
  expect(memoryOf(ITEM_A), "Item A keeps its own choices").toEqual(remembered);
});

it("shows the choices of the next Item when Zotero changes while the view moves to it", async () => {
  const slow = Promise.withResolvers<void>();
  const { view, until, zoteroChanged } = await openOnItemA({
    reading: { [ITEM_B]: slow.promise },
  });
  view.pinItem(ITEM_B);
  const changed = zoteroChanged();
  slow.resolve();
  await changed;
  await until((s) => s.itemKey === ITEM_B && s.selectedAttachmentKey !== null);
  expect(
    view.snapshot.selectedColors,
    "Item B does not show the color chosen for Item A",
  ).toEqual([]);
});

const shownCards = (view: AnnotationView) =>
  view.snapshot.annotations?.map(({ key }) => key) ?? null;

it("shows the cards of an Item when the view loads it again while it reads them", async () => {
  const asked = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<void>();
  let reads = 0;
  const { view } = await openView({
    cardsRead: async () => {
      reads += 1;
      if (reads > 1) return;
      asked.resolve();
      await slow.promise;
    },
  });
  view.pinItem(ITEM_B);
  await asked.promise;
  await view.setState(view.getState(), { history: false });
  await view.read;
  slow.resolve();
  expect(shownCards(view)).toEqual([cardOf("PDFBBBB1")]);
});

it("shows the cards of an Item again when the view returns to it before the next Item loads", async () => {
  const slow = Promise.withResolvers<void>();
  const { view } = await openView({
    reading: { [ITEM_A]: slow.promise },
    cardsRead: () => Promise.resolve(),
  });
  view.pinItem(ITEM_B);
  await view.read;
  expect(shownCards(view), "Item B shows its cards").toEqual([
    cardOf("PDFBBBB1"),
  ]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  view.pinItem(ITEM_A);
  view.pinItem(ITEM_B);
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
  await view.read;
  slow.resolve();
  expect(shownCards(view)).toEqual([cardOf("PDFBBBB1")]);
});

it("shows the PDF and the card of an annotation that a notice leads to", async () => {
  const { view } = await openView({ cardsRead: () => Promise.resolve() });
  await view.revealAnnotation(cardOf("PDFAAAA2"), {
    itemKey: ITEM_A,
    attachmentKey: "PDFAAAA2",
  });
  expect(view.snapshot).toMatchObject({
    followMode: "pinned",
    itemKey: ITEM_A,
    selectedAttachmentKey: "PDFAAAA2",
  });
  expect(shownCards(view)).toEqual([cardOf("PDFAAAA2")]);
});

const PDF = "PDFBBBB1";
const OLD = cardOf(PDF);
const NEW = "CARDNEW1";

async function openWithCards(keys: string[]) {
  const annotations = repository();
  annotations.capabilities[PDF] = { kind: "writable" };
  annotations.lists[PDF] = listOf(PDF, keys);
  const database = {
    holds: keys,
    leavesOut: [] as string[],
    tags: {} as Record<string, string[]>,
    afterRun: () => {},
  };
  const opened = await openView({
    library: {
      repository: annotations.api,
      run: ({ filter }) => {
        const outcome = cardsOf(
          PDF,
          database.holds.filter((key) =>
            filter?.includes(NEW)
              ? key === NEW
              : !database.leavesOut.includes(key),
          ),
          database.tags,
        );
        database.afterRun();
        return outcome;
      },
    },
  });
  const { view, until } = opened;
  view.pinItem(ITEM_B);
  await until((s) => s.annotations?.length === keys.length);
  await view.read;
  return { ...opened, annotations, database };
}

async function openWithNewCard() {
  const opened = await openWithCards([OLD]);
  const { until, annotations } = opened;
  annotations.lists[PDF] = listOf(PDF, [NEW, OLD]);
  annotations.emit("annotations-changed", PDF);
  await until((s) => s.annotations?.length === 2);
  return opened;
}

it("keeps the card of a new annotation through a change of a database that does not hold the annotation yet", async () => {
  const { view, zoteroChanged, database } = await openWithNewCard();

  await zoteroChanged();
  expect(shownCards(view), "Zotero has not stored it").toEqual([NEW, OLD]);

  database.holds = [OLD, NEW];
  await zoteroChanged();
  expect(shownCards(view), "Zotero has stored it").toEqual([OLD, NEW]);
});

it("keeps the card of a new annotation that Zotero stores while the view reads its rows", async () => {
  const { view, zoteroChanged, database } = await openWithNewCard();
  database.afterRun = () => {
    database.holds = [OLD, NEW];
  };

  await zoteroChanged();
  expect(shownCards(view)).toEqual([OLD, NEW]);
});

it("takes out the card of a new annotation that the query leaves out once the database holds the annotation", async () => {
  const { view, zoteroChanged, database } = await openWithNewCard();
  database.holds = [OLD, NEW];
  database.leavesOut = [NEW];

  await zoteroChanged();
  expect(shownCards(view)).toEqual([OLD]);
});

it("takes out the card of a new annotation that the query leaves out when the database held the annotation before the list did", async () => {
  const { view, until, zoteroChanged, annotations, database } =
    await openWithCards([OLD]);
  database.holds = [OLD, NEW];
  database.leavesOut = [NEW];
  await zoteroChanged();

  annotations.lists[PDF] = listOf(PDF, [NEW, OLD]);
  annotations.emit("annotations-changed", PDF);
  await until((s) => s.annotations?.length === 2);

  await until((s) => s.annotations?.length === 1);
  expect(shownCards(view)).toEqual([OLD]);
});

it("takes out the card of a new annotation that the query leaves out when the list learns only after two database changes that Zotero stored it", async () => {
  const { view, until, zoteroChanged, annotations, database } =
    await openWithCards([OLD]);
  const stored = listOf(PDF, [NEW, OLD]);
  const listRun = Promise.withResolvers<void>();
  database.afterRun = listRun.resolve;
  annotations.lists[PDF] = {
    ...stored,
    annotations: stored.annotations.map((annotation) =>
      annotation.key === NEW ? { ...annotation, version: null } : annotation,
    ),
  };
  annotations.emit("annotations-changed", PDF);
  await listRun.promise;
  await view.read;
  database.holds = [OLD, NEW];
  database.leavesOut = [NEW];
  await zoteroChanged();
  await zoteroChanged();

  annotations.lists[PDF] = stored;
  annotations.emit("annotations-changed", PDF);

  await until((s) => s.annotations?.length === 1);
  expect(shownCards(view)).toEqual([OLD]);
});

async function openWithUnsaved(field: "comment" | "tags") {
  const opened = await openWithNewCard();
  const { until, zoteroChanged, annotations, database } = opened;
  database.holds = [NEW, OLD];
  await zoteroChanged();
  const draft = {
    annotationKey: NEW,
    attachmentKey: PDF,
    serverID: "SERVER00000A",
    state: { kind: "editing" as const },
  };
  annotations.changeState(
    NEW,
    field === "tags"
      ? { tagDraft: { ...draft, baseline: [], names: ["exam question"] } }
      : {
          textDrafts: {
            comment: { ...draft, baseline: "", text: "Ask Marie" },
            text: null,
          },
        },
  );
  await until((s) => s.tagDrafts.has(NEW) || s.fieldDrafts.comment.has(NEW));
  return opened;
}

it.each(["comment", "tags"] as const)(
  "keeps the card of an annotation with unsaved %s when the database loses the annotation before its list does",
  async (field) => {
    const { view, zoteroChanged, database } = await openWithUnsaved(field);

    database.holds = [OLD];
    await zoteroChanged();

    expect(shownCards(view)).toEqual([NEW, OLD]);
  },
);

it("keeps the card with an open editor and no unsaved words when the database loses the annotation before its list does", async () => {
  const { view, choose, zoteroChanged, database } = await openWithNewCard();
  database.holds = [NEW, OLD];
  await zoteroChanged();
  choose({ editing: { annotationKey: NEW, field: "comment" } });

  database.holds = [OLD];
  await zoteroChanged();

  expect(shownCards(view)).toEqual([NEW, OLD]);
});

it("takes out the card of an annotation with unsaved tags that the query leaves out while the database holds the annotation", async () => {
  const { view, zoteroChanged, database } = await openWithUnsaved("tags");

  database.leavesOut = [NEW];
  await zoteroChanged();

  expect(shownCards(view)).toEqual([OLD]);
});

const GROUPED_BY_TAG = `views:
  - type: annotations
    name: Annotations
    from: annotations
    groupBy:
      property: tags[]
`;

const placesOf = ({ snapshot }: AnnotationView) =>
  snapshot.groups?.map(
    ({ group, annotationKey }) => `${group.key}/${annotationKey}`,
  ) ?? snapshot.annotations?.map(({ key }) => key);

type Database = Awaited<ReturnType<typeof openWithCards>>["database"];

it.each<{
  what: string;
  cards?: string[];
  query?: string;
  change: (database: Database) => void;
}>([
  {
    what: "leaves it out",
    change: (database) => {
      database.leavesOut = [NEW];
    },
  },
  {
    what: "moves it below another card",
    change: (database) => {
      database.holds = [OLD, NEW];
    },
  },
  {
    what: "moves it above another card",
    cards: [OLD, NEW],
    change: (database) => {
      database.holds = [NEW, OLD];
    },
  },
  {
    what: "gives it a second group",
    query: GROUPED_BY_TAG,
    change: (database) => {
      database.tags[NEW] = ["exam", "figure"];
    },
  },
])(
  "keeps the card with an open editor in its place when the query $what, until the editor closes",
  async ({ cards = [NEW, OLD], query, change }) => {
    const { view, choose, until, zoteroChanged, database } =
      await openWithCards(cards);
    database.tags = { [NEW]: ["figure"], [OLD]: ["figure"] };
    if (query)
      await view.setState({ ...view.getState(), query }, { history: false });
    await zoteroChanged();
    const before = placesOf(view);
    choose({ editing: { annotationKey: NEW, field: "comment" } });

    change(database);
    await zoteroChanged();
    expect(placesOf(view)).toEqual(before);

    choose({ editing: null });
    await until(() => placesOf(view)?.join() !== before?.join());
  },
);

it("takes out the card that the query leaves out once its editor closes, also when the query leaves out a new annotation", async () => {
  const { view, choose, until, zoteroChanged, database } =
    await openWithNewCard();
  choose({ editing: { annotationKey: OLD, field: "comment" } });
  database.holds = [OLD, NEW];
  database.leavesOut = [OLD, NEW];
  await zoteroChanged();
  expect(shownCards(view)).toEqual([NEW, OLD]);

  choose({ editing: null });
  await until((s) => s.annotations?.length === 0);
});

it("shows another card that the query adds above the card with an open editor", async () => {
  const { view, choose, zoteroChanged, database } = await openWithCards([
    OLD,
    NEW,
  ]);
  database.leavesOut = [OLD];
  await zoteroChanged();
  expect(shownCards(view)).toEqual([NEW]);
  choose({ editing: { annotationKey: NEW, field: "comment" } });

  database.leavesOut = [];
  await zoteroChanged();

  expect(shownCards(view)).toEqual([OLD, NEW]);
});
