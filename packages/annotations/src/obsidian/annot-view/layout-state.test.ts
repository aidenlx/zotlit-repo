import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type { App } from "obsidian";
import { Scope } from "obsidian";
import { expect, it, onTestFinished, vi } from "vitest";

import {
  setMockPlatform,
  resetMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type {
  AnnotationsLayoutDeps,
  AnnotationsLayoutHost,
} from "./layout.tsx";
import { AnnotationsLayout } from "./layout.tsx";

import { makeAnnotHost } from "#__fixtures__/annot-view/host.ts";
import {
  ALPHA,
  BETA,
  LISTS,
  record,
  repository,
} from "#__fixtures__/annot-view/layout.ts";
import {
  annotation,
  repositoryOver,
} from "#__fixtures__/pdf-annotation-editor.ts";
import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { cardPlace } from "#core/annot-view/card-selection.ts";
import { ReaderSessionHost } from "#core/reader-session/session.ts";
import { shownTagNames } from "#obsidian/annot-view/card-controls.ts";
import {
  annotationInsertSnapshot,
  visibleOrder,
} from "#obsidian/annot-view/state.ts";

type LayoutOptions = Pick<
  AnnotationsLayoutHost,
  "showNewRecords" | "onListChanged"
>;

function layoutOver(
  annotations: AnnotationRepository["Service"],
  options: LayoutOptions = {},
) {
  const tellClosedEdit = vi.fn(() => Effect.void);
  const host = makeAnnotHost(layerUnreadViewServices, {
    annotations,
    tellClosedEdit,
  });
  const layout = new AnnotationsLayout(
    {
      app: stubService<App>("App", {}),
      opener: stubService<AnnotationsLayoutDeps["opener"]>("TargetOpener", {}),
      registry: host.registry,
    },
    { sourcePath: () => "", scope: new Scope(), ...options },
  );
  setMockPlatform({ isMacOS: true });
  onTestFinished(async () => {
    layout.unload();
    resetMockPlatform();
    await host[Symbol.asyncDispose]();
  });
  layout.load();
  return { layout, tellClosedEdit };
}

async function openLayout(options: LayoutOptions = {}) {
  const repo = repository();
  const { layout, tellClosedEdit } = layoutOver(repo.api, options);
  await layout.showRows(
    [ALPHA, BETA].map(({ key, parentKey }) => ({
      annotationKey: key,
      attachmentKey: parentKey,
    })),
  );
  return { layout, repo, tellClosedEdit };
}

function annotationKeys(layout: AnnotationsLayout) {
  return layout.store.getState().annotations?.map(({ key }) => key);
}

it("prepares each dragged card with the source of its own Attachment", async () => {
  const { layout } = await openLayout();
  const state = layout.store.getState();
  expect(annotationInsertSnapshot(state, ALPHA).source).toEqual(
    LISTS.PDFAAAAA!.source,
  );
  expect(annotationInsertSnapshot(state, BETA).source).toEqual(
    LISTS.PDFBBBBB!.source,
  );
  expect(annotationInsertSnapshot(state, { ...ALPHA }).source).toBeNull();
});
it("gives each card the Editing Capability of its own Attachment", async () => {
  const { layout } = await openLayout();
  expect(layout.store.getState().capabilities.get(ALPHA.parentKey)).toEqual({
    kind: "writable",
  });
  expect(layout.store.getState().capabilities.get(BETA.parentKey)).toEqual({
    kind: "authorization-required",
  });
});

it("marks a failed Attachment's rows unresolved and keeps the other Attachment's cards", async () => {
  const { layout, repo } = await openLayout();
  repo.api.read.mockImplementation((key) =>
    key === ALPHA.parentKey
      ? cannotFail(
          "The test makes the Attachment read fail",
          new Error("Attachment read failed"),
        )
      : Effect.succeed(LISTS[key] ?? null),
  );

  expect(
    await layout.showRows([
      { annotationKey: ALPHA.key, attachmentKey: ALPHA.parentKey },
      { annotationKey: BETA.key, attachmentKey: BETA.parentKey },
    ]),
  ).toBe(false);

  expect(layout.store.getState().unresolved).toEqual([ALPHA.key]);
  expect(annotationKeys(layout)).toEqual([BETA.key]);
});

it("reads again only the Attachment whose list changed, and keeps the others", async () => {
  const { layout, repo } = await openLayout({ showNewRecords: true });
  repo.api.read.mockClear();
  const GAMMA = record("CCCC3333", "PDFBBBBB", "gamma");
  repo.lists.PDFBBBBB = { ...LISTS.PDFBBBBB!, annotations: [BETA, GAMMA] };

  repo.emit("annotations-changed", "PDFBBBBB");
  await layout.read;

  expect(repo.api.read.mock.calls).toEqual([["PDFBBBBB"]]);
  expect(annotationKeys(layout)).toEqual([ALPHA.key, BETA.key, GAMMA.key]);
});

const DELTA = record("DDDD4444", "PDFAAAAA", "delta");

it("shows only the rows a query gives, in the query's order, under their group headings", async () => {
  const { layout, repo } = await openLayout();
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, DELTA] };
  await layout.showRows([
    {
      annotationKey: BETA.key,
      attachmentKey: "PDFBBBBB",
      group: { key: "ITEMB", label: "Item B" },
    },
    {
      annotationKey: DELTA.key,
      attachmentKey: "PDFAAAAA",
      group: { key: "ITEMA", label: "Item A" },
    },
  ]);
  expect(annotationKeys(layout)).toEqual([BETA.key, DELTA.key]);
  const headings = layout.store
    .getState()
    .groups?.map(({ group }) => group.label);
  expect(headings).toEqual(["Item B", "Item A"]);
  expect(layout.store.getState().unresolved).toEqual([]);
});

it("holds the new Attachment list before it releases the list it replaces", async () => {
  const { layout, repo } = await openLayout();
  layout.clear();
  const held: string[][] = [];
  const released: string[][] = [];
  repo.hold.mockImplementation((keys) =>
    Effect.sync(() => {
      const heldKeys = [...keys];
      held.push(heldKeys);
      return {
        [Symbol.dispose]: () => {
          released.push(heldKeys);
        },
      };
    }),
  );

  await layout.showRows([
    { annotationKey: ALPHA.key, attachmentKey: ALPHA.parentKey },
  ]);
  expect(held).toEqual([[ALPHA.parentKey]]);
  expect(released).toEqual([]);

  const reading = Promise.withResolvers<(typeof LISTS)["PDFBBBBB"]>();
  repo.api.read.mockImplementation((key) =>
    key === BETA.parentKey
      ? Effect.promise(() => reading.promise)
      : Effect.succeed(repo.lists[key] ?? null),
  );
  const showing = layout.showRows([
    { annotationKey: BETA.key, attachmentKey: BETA.parentKey },
  ]);
  expect(held).toEqual([[ALPHA.parentKey], [BETA.parentKey]]);
  expect(released).toEqual([]);

  reading.resolve(LISTS.PDFBBBBB!);
  await showing;
  await layout.read;
  expect(released).toEqual([[ALPHA.parentKey]]);
});

it("names the rows a query gives that no Attachment's list holds", async () => {
  const { layout } = await openLayout();
  await layout.showRows([
    { annotationKey: ALPHA.key, attachmentKey: "PDFAAAAA" },
    { annotationKey: "GONE0000", attachmentKey: "PDFAAAAA" },
    { annotationKey: "NOLIST00", attachmentKey: "PDFMISSING" },
  ]);
  expect(annotationKeys(layout)).toEqual([ALPHA.key]);
  expect(layout.store.getState().unresolved).toEqual(["GONE0000", "NOLIST00"]);
});

it("keeps a recoloured row on screen while the query's rows stand", async () => {
  const { layout, repo } = await openLayout();
  await layout.showRows([
    { annotationKey: ALPHA.key, attachmentKey: "PDFAAAAA" },
  ]);
  const recoloured = { ...ALPHA, color: "#ff6666" };
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [recoloured] };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;
  expect(annotationKeys(layout)).toEqual([ALPHA.key]);
  expect(layout.store.getState().annotations).toEqual([recoloured]);
});

it("tells the host once a list it shows gains or loses an Annotation", async () => {
  const onListChanged = vi.fn();
  const { layout, repo } = await openLayout({ onListChanged });
  const change = async (attachmentKey: string) => {
    repo.emit("annotations-changed", attachmentKey);
    await layout.read;
  };

  repo.lists.PDFAAAAA = {
    ...LISTS.PDFAAAAA!,
    annotations: [{ ...ALPHA, color: "#ff6666" }],
  };
  await change("PDFAAAAA");
  expect(onListChanged).not.toHaveBeenCalled();

  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, DELTA] };
  await change("PDFAAAAA");
  expect(onListChanged).toHaveBeenCalledTimes(1);
  await change("PDFAAAAA");
  expect(onListChanged).toHaveBeenCalledTimes(1);

  repo.lists.PDFAAAAA = LISTS.PDFAAAAA!;
  await change("PDFAAAAA");
  expect(onListChanged).toHaveBeenCalledTimes(2);

  await change("PDFOTHER");
  expect(onListChanged).toHaveBeenCalledTimes(2);
});

it("keeps a new Annotation on screen when the run its list change asked for has not read it yet", async () => {
  const { layout, repo } = await openLayout({ showNewRecords: true });
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, DELTA] };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;
  expect(annotationKeys(layout)).toEqual([ALPHA.key, DELTA.key, BETA.key]);

  expect(layout.keepsBack([ALPHA.key, BETA.key], "list-change")).toBe(true);

  expect(
    layout.keepsBack([ALPHA.key, DELTA.key, BETA.key], "list-change"),
  ).toBe(false);
});

it("shows a card for an Annotation that Zotero does not have yet when the view opens after it was made", async () => {
  const { layout, repo } = await openLayout({ showNewRecords: true });
  const unsent = { ...DELTA, version: null };
  const open = () =>
    layout.showRows([
      { annotationKey: ALPHA.key, attachmentKey: "PDFAAAAA" },
      { annotationKey: BETA.key, attachmentKey: "PDFBBBBB" },
    ]);
  layout.clear();
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, unsent] };
  await open();
  expect(annotationKeys(layout)).toEqual([ALPHA.key, DELTA.key, BETA.key]);

  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, DELTA] };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;
  expect(annotationKeys(layout), "no query ran yet").toContain(DELTA.key);
  await open();
  expect(
    annotationKeys(layout),
    "the query leaves out an Annotation that Zotero has",
  ).toEqual([ALPHA.key, BETA.key]);
});

it("keeps the card of an Annotation that Zotero deleted when its query lands first", async () => {
  const { layout, repo } = await openLayout({ showNewRecords: true });
  await layout.showRows(
    [{ annotationKey: BETA.key, attachmentKey: BETA.parentKey }],
    [ALPHA.parentKey],
  );
  expect(annotationKeys(layout)).toEqual([BETA.key]);

  repo.lists.PDFAAAAA = {
    ...LISTS.PDFAAAAA!,
    annotations: [{ ...ALPHA, version: null }],
  };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;

  expect(annotationKeys(layout)).toContain(ALPHA.key);
});

it.each([
  {
    how: "another editor opens",
    end: (layout: AnnotationsLayout) =>
      layout.store.setState({
        editing: { annotationKey: ALPHA.key, field: "tags" },
      }),
  },
  { how: "the view closes", end: (layout) => layout.unload() },
])(
  "closes an editor and tells what became of it when $how",
  async ({ end }) => {
    const { layout, repo, tellClosedEdit } = await openLayout();
    const comment = { annotationKey: ALPHA.key, field: "comment" } as const;
    layout.store.setState({ editing: comment });
    layout.store.setState({ editing: { ...comment } });
    expect(repo.closeEditor).not.toHaveBeenCalled();

    end(layout);

    expect(repo.closeEditor).toHaveBeenCalledExactlyOnceWith(
      "comment",
      ALPHA.key,
    );
    expect(tellClosedEdit).toHaveBeenCalledExactlyOnceWith(ALPHA.key, {
      kind: "saved",
    });
  },
);

it("keeps the open editor, the selection and the place of a card whose mark gets a new key", async () => {
  const { layout, repo } = await openLayout();
  const group = { key: "ITEMA", label: "Item A" };
  await layout.showRows([
    { annotationKey: BETA.key, attachmentKey: "PDFBBBBB", group },
    { annotationKey: ALPHA.key, attachmentKey: "PDFAAAAA", group },
  ]);
  const place = cardPlace(ALPHA.key, group.key);
  layout.store.setState({
    editing: { annotationKey: ALPHA.key, field: "comment" },
    cardSelection: { selected: [ALPHA.key], anchor: place, focus: place },
  });
  const cards = () => visibleOrder(layout.store.getState());
  const [first] = cards();

  const kept = { ...ALPHA, key: "KEPT5555", formerKeys: [ALPHA.key] };
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [kept] };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;

  const now = cardPlace(kept.key, group.key);
  expect(cards()).toEqual([first, now]);
  expect(layout.store.getState()).toMatchObject({
    editing: { annotationKey: kept.key, field: "comment" },
    cardSelection: { selected: [kept.key], anchor: now, focus: now },
  });
  expect(repo.closeEditor).not.toHaveBeenCalled();
});

it("keeps a card in a searched list while its editor is open and its words no longer match", async () => {
  const { layout, repo } = await openLayout();
  const cards = () => visibleOrder(layout.store.getState());
  layout.store.setState({ filterQuery: "alpha" });
  expect(cards()).toEqual([ALPHA.key]);
  layout.store.setState({
    editing: { annotationKey: ALPHA.key, field: "text" },
  });

  repo.lists.PDFAAAAA = {
    ...LISTS.PDFAAAAA!,
    annotations: [{ ...ALPHA, text: "alph" }],
  };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;
  expect(cards()).toEqual([ALPHA.key]);

  layout.store.setState({ editing: null });
  expect(cards()).toEqual([]);
});

it("keeps waiting for a new Annotation through a rerun of the same request that no list change asked for", async () => {
  const { layout, repo } = await openLayout({ showNewRecords: true });
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, DELTA] };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;

  expect(layout.keepsBack([ALPHA.key, BETA.key], "rerun")).toBe(false);

  expect(layout.keepsBack([ALPHA.key, BETA.key], "list-change")).toBe(true);
});

it("waits no more for a new Annotation once a new request shows without it", async () => {
  const { layout, repo } = await openLayout({ showNewRecords: true });
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, DELTA] };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;

  expect(layout.keepsBack([ALPHA.key, BETA.key], "new-request")).toBe(false);

  repo.lists.PDFAAAAA = {
    ...LISTS.PDFAAAAA!,
    annotations: [ALPHA, DELTA, { ...ALPHA, key: "EPSILON1" }],
  };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;
  expect(
    layout.keepsBack([ALPHA.key, "EPSILON1", BETA.key], "list-change"),
  ).toBe(false);
});

it("waits no more for a new Annotation the repository no longer holds", async () => {
  const { layout, repo } = await openLayout({ showNewRecords: true });
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, DELTA] };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;
  repo.lists.PDFAAAAA = LISTS.PDFAAAAA!;

  expect(layout.keepsBack([ALPHA.key, BETA.key], "list-change")).toBe(false);
});

it("keeps the PDF's selection of a new Annotation while a rerun has not read it yet", async () => {
  const { layout, repo } = await openLayout({ showNewRecords: true });
  const select = vi.fn();
  const session = new ReaderSessionHost({
    source: "obsidian-pdf",
    navigate: () => {},
    select,
  });
  layout.bindReader(session);
  repo.lists.PDFAAAAA = { ...LISTS.PDFAAAAA!, annotations: [ALPHA, DELTA] };
  repo.emit("annotations-changed", "PDFAAAAA");
  await layout.read;
  session.reportSelection([DELTA.key]);
  layout.readerSelectionChanged(session);
  expect(layout.store.getState().cardSelection.selected).toEqual([DELTA.key]);

  expect(layout.keepsBack([ALPHA.key, BETA.key], "rerun")).toBe(false);
  await layout.showRows([
    { annotationKey: ALPHA.key, attachmentKey: "PDFAAAAA" },
    { annotationKey: BETA.key, attachmentKey: "PDFBBBBB" },
  ]);
  expect(select).not.toHaveBeenCalled();

  await layout.showRows([
    { annotationKey: ALPHA.key, attachmentKey: "PDFAAAAA" },
    { annotationKey: DELTA.key, attachmentKey: "PDFAAAAA" },
    { annotationKey: BETA.key, attachmentKey: "PDFBBBBB" },
  ]);
  expect(annotationKeys(layout)).toEqual([ALPHA.key, DELTA.key, BETA.key]);
  expect(layout.store.getState().cardSelection.selected).toEqual([DELTA.key]);
  expect(select).not.toHaveBeenCalled();
});

it("updates every card that a batched group write changed", async () => {
  const { layout, repo } = await openLayout();
  Atom.batch(() => {
    repo.changeAnnotation(ALPHA.key, { kind: "idle" });
    repo.changeAnnotation(BETA.key, {
      kind: "conflict",
      conflict: { write: "color", attempted: "#ff6666", fresh: "#5fb236" },
    });
  });
  expect(layout.store.getState().mutations.get(ALPHA.key)?.kind).toBe("idle");
  expect(layout.store.getState().mutations.get(BETA.key)?.kind).toBe(
    "conflict",
  );
});

it("shows the saved tags of a card from the moment its tag draft goes", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, repository: zotero } = await repositoryOver(stack, [
    annotation("WRDS2222", "highlight", {
      pageIndex: 0,
      rects: [[0, 0, 9, 9]],
    }),
  ]);
  const reading = Promise.withResolvers<void>();
  let isReadHeld = false;
  const { layout } = layoutOver({
    ...service,
    read: (key) =>
      Effect.andThen(
        Effect.promise(async () => isReadHeld && (await reading.promise)),
        service.read(key),
      ),
  });
  await layout.showRows([
    { annotationKey: "WRDS2222", attachmentKey: "RGRPDF24" },
  ]);
  isReadHeld = true;
  zotero.editTags("WRDS2222", ["method"]);
  const draft = () => layout.store.getState().tagDrafts.get("WRDS2222") ?? null;
  await vi.waitFor(() => expect(draft()?.names).toEqual(["method"]));
  const shownLater: string[] = [];
  stack.defer(
    layout.store.subscribe(
      ({ annotations }) =>
        shownTagNames(
          annotations!.find(({ key }) => key === "WRDS2222")!,
          draft(),
        ).join(),
      (tags) => shownLater.push(tags),
    ),
  );

  await zotero.submitTags("WRDS2222");
  await vi.waitFor(() => expect(draft()).toBeNull());
  reading.resolve();
  await layout.read;
  expect(shownLater).toEqual([]);
});

it("shows a comment that changed in Zotero once the user refreshes the view", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, zotero } = await repositoryOver(stack, [
    annotation("WRDS2222", "highlight", {
      pageIndex: 0,
      rects: [[0, 0, 9, 9]],
    }),
  ]);
  const { layout } = layoutOver(service);
  await layout.showRows([
    { annotationKey: "WRDS2222", attachmentKey: "RGRPDF24" },
  ]);
  const comments = () =>
    layout.store.getState().annotations?.map(({ comment }) => comment);
  expect(comments()).toEqual([null]);

  zotero.changeInZotero("WRDS2222", { comment: "changed in Zotero" });
  await layout.refresh();

  expect(comments()).toEqual(["changed in Zotero"]);
});
