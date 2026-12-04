import type { WorkbenchDocumentKind } from "#core/document/index.ts";
import { Effect, Queue } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vitest";

import { fakeHost, TEST_RUNTIME } from "./__fixtures__/test-host.tsx";
import { createWorkbenchEditor } from "./editor.tsx";
import type { WorkbenchItemData, WorkbenchViewState } from "./model.ts";
import {
  applyDocumentKindDefaults,
  chooseAnnotation,
  chooseCitation,
  chooseItem,
  fieldsFocusMove,
  moveFieldsFocus,
  choosePartialProfile,
  INITIAL_VIEW,
  setAdvanced,
  setPreview,
  setRoot,
  setTab,
} from "./model.ts";
import type { ViewSize } from "./panel-layout.ts";
import {
  PANEL_WIDTH,
  setPanelWidth,
  setPreviewHeight,
  showPreview,
} from "./panel-layout.ts";

import { whenAtom } from "#__fixtures__/atoms.ts";
import { WorkbenchDocumentController } from "#core/document/controller.ts";
import { DEFAULT_PROFILE_SOURCE } from "#core/render/default-profile.ts";
import {
  CITATION_EXAMPLE_ITEM,
  SAMPLE_ANNOTATIONS,
  SAMPLE_ITEMS,
} from "#core/render/index.ts";

const PAPER = SAMPLE_ITEMS[0]!;
const CHOICE = { id: "1:ABCDEFGH", title: "A paper" } as const;

const itemData = () => Atom.make<WorkbenchItemData>({ snapshot: null });

function load(opened: ReturnType<typeof open>) {
  opened.registry.update(opened.itemData, (data) => ({
    ...data,
    snapshot: PAPER,
  }));
}

function open(
  options: {
    view?: Atom.Writable<WorkbenchViewState>;
    kind?: WorkbenchDocumentKind;
    partialName?: Atom.Atom<string | null>;
    viewSize?: Atom.Atom<ViewSize | null>;
  } = {},
) {
  const { kind, ...rest } = options;
  const host = fakeHost();
  const controller = new WorkbenchDocumentController(
    kind && kind !== "profile" ? "Body" : DEFAULT_PROFILE_SOURCE,
    kind ? { kind } : {},
  );
  const registry = AtomRegistry.make({
    defaultIdleTTL: 0,
    timeoutResolution: 1,
  });
  const data = itemData();
  const editor = createWorkbenchEditor({
    host,
    controller,
    registry,
    runtime: TEST_RUNTIME,
    itemData: () => data,
    ...rest,
  });
  return {
    host,
    itemData: data,
    controller,
    registry,
    editor,
    model: editor.model,
    [Symbol.dispose]() {
      editor[Symbol.dispose]();
      registry.dispose();
    },
  };
}

const started = (host: ReturnType<typeof fakeHost>) =>
  Effect.runPromise(Queue.take(host.started));

function noteEdit(controller: WorkbenchDocumentController, insert: string) {
  const { from } = controller.sliceRange("note");
  controller.dispatch({ changes: { from, insert }, userEvent: "input.type" });
}

describe("the Workbench model", () => {
  it.each([
    {
      kind: "citation",
      current: ["properties", "filename", true],
      next: ["citation", "citation", false],
    },
    {
      kind: "partial",
      current: ["citation", "citation", true],
      next: ["partial", "annotation", false],
    },
    {
      kind: "profile",
      current: ["citation", "citation", false],
      next: ["note", "note", false],
    },
    {
      kind: "profile",
      current: ["properties", "filename", true],
      next: ["properties", "filename", true],
    },
  ] as const)(
    "applies $kind document defaults to the editor state",
    ({ kind, current: [tab, root, advanced], next }) => {
      const state: WorkbenchViewState = {
        ...INITIAL_VIEW,
        tab,
        root,
        advanced,
      };
      expect(
        applyDocumentKindDefaults(state, kind, "annotation"),
      ).toMatchObject({
        tab: next[0],
        root: next[1],
        advanced: next[2],
      });
    },
  );

  it("reads the chosen Item back from the model", () => {
    using opened = open();
    const { registry, model } = opened;
    registry.update(model.view, chooseItem(CHOICE));
    expect(registry.get(model.item)).toEqual(CHOICE);
  });

  it("reads and writes the state a host view atom holds", () => {
    const view = Atom.make<WorkbenchViewState>({
      ...INITIAL_VIEW,
      tab: "properties",
    });
    using opened = open({ view });
    const { registry, model } = opened;
    expect(registry.get(model.tab)).toBe("properties");
    registry.update(view, setTab("name"));
    expect(registry.get(model.tab)).toBe("name");
    registry.update(model.view, setAdvanced(true));
    expect(registry.get(view).advanced).toBe(true);
  });

  it("keeps the state when a transition changes nothing", () => {
    using opened = open();
    const { registry, model } = opened;
    const view = registry.get(model.view);
    const choices = registry.get(model.choices);
    for (const transition of [
      setTab("note"),
      setRoot("note"),
      chooseItem(null),
    ])
      registry.update(model.view, transition);
    registry.update(model.choices, setPreview({ mode: "create", live: true }));
    registry.update(model.choices, chooseAnnotation(null));
    expect(registry.get(model.view)).toBe(view);
    expect(registry.get(model.choices)).toBe(choices);
  });

  it("feeds the chosen annotation and preview mode to the render", async () => {
    using opened = open();
    const { registry, model, host } = opened;
    registry.update(model.view, chooseItem(CHOICE));
    load(opened);
    registry.update(model.choices, chooseAnnotation(SAMPLE_ANNOTATIONS[1]!.id));
    registry.update(model.choices, setPreview({ mode: "update" }));
    registry.set(model.scheduler.run, undefined);
    await started(host);
    expect(host.renders).toHaveLength(1);
    const { request } = host.renders[0]!;
    expect(request).toMatchObject({ mode: "update", snapshot: PAPER });
    expect(request.annotation?.id).toBe(SAMPLE_ANNOTATIONS[1]!.id);
    expect(request.citation).toBeUndefined();
    expect(request.partial).toBeUndefined();
  });

  it("feeds a Shared Partial's caller and Profile to the render", async () => {
    const partialName = Atom.make<string | null>("book-details");
    using opened = open({ kind: "partial", partialName });
    const { registry, model, host } = opened;
    registry.update(model.view, chooseItem(CHOICE));
    load(opened);
    registry.update(model.view, setRoot("annotation"));
    registry.update(model.choices, choosePartialProfile("thesis"));
    registry.set(model.scheduler.run, undefined);
    await started(host);
    expect(host.renders[0]!.request.partial).toEqual({
      name: "book-details",
      context: "annotation",
      profile: "thesis",
    });
  });

  it("feeds the chosen Citation set, whose built-in example outranks the Item", async () => {
    using opened = open({ kind: "citation" });
    const { registry, model, host } = opened;
    registry.update(model.view, chooseItem(CHOICE));
    load(opened);
    registry.update(model.choices, chooseCitation({ variant: "alt" }));
    registry.set(model.scheduler.run, undefined);
    await started(host);
    expect(host.renders[0]!.request).toMatchObject({
      snapshot: CITATION_EXAMPLE_ITEM,
      citation: { variant: "alt", example: "one-item" },
    });
  });
});

describe("the side panels", () => {
  it("starts with the Preview hidden at its initial width, and the Fields Panel closed", () => {
    using opened = open();
    const { registry, model } = opened;
    expect(registry.get(model.panels)).toEqual({
      fields: { pinned: false, hidden: false, width: 320 },
      preview: { shown: false, width: 400, height: 40 },
    });
    expect(registry.get(model.fieldsPanel)).toBe("closed");
  });

  it("shows the Preview", () => {
    using opened = open();
    const { registry, model } = opened;
    registry.update(model.panels, showPreview(true));
    expect(registry.get(model.panels)).toEqual({
      fields: { pinned: false, hidden: false, width: 320 },
      preview: { shown: true, width: 400, height: 40 },
    });
  });

  it("sets a panel's width in whole pixels", () => {
    using opened = open();
    const { registry, model } = opened;
    registry.update(model.panels, setPanelWidth("preview", 520.4));
    expect(registry.get(model.panels).preview.width).toBe(520);
  });

  it("holds a panel's width within the limits", () => {
    using opened = open();
    const { registry, model } = opened;
    registry.update(model.panels, setPanelWidth("preview", 10));
    expect(registry.get(model.panels).preview.width).toBe(PANEL_WIDTH.min);
  });

  it("keeps the panels when a transition changes nothing", () => {
    using opened = open();
    const { registry, model } = opened;
    const panels = registry.get(model.panels);
    registry.update(model.panels, showPreview(false));
    registry.update(model.panels, setPanelWidth("preview", 400));
    expect(registry.get(model.panels)).toBe(panels);
  });

  it("holds the Preview's height under the editor within its shares", () => {
    using opened = open();
    const { registry, model } = opened;
    registry.update(model.panels, setPreviewHeight(55.4));
    expect(registry.get(model.panels).preview.height).toBe(55);
    registry.update(model.panels, setPreviewHeight(95));
    expect(registry.get(model.panels).preview.height).toBe(80);
    registry.update(model.panels, setPreviewHeight(5));
    expect(registry.get(model.panels).preview.height).toBe(20);
  });

  it("places the panels from the view size the host measures, and keeps the panels", () => {
    const viewSize = Atom.make<ViewSize | null>({ width: 1200, height: 800 });
    using opened = open({ viewSize });
    const { registry, model } = opened;
    registry.update(model.panels, showPreview(true));
    const panels = registry.get(model.panels);
    expect(registry.get(model.placement)).toEqual({
      preview: "side",
      fields: "closed",
      canPin: true,
    });
    registry.set(viewSize, { width: 560, height: 800 });
    expect(registry.get(model.placement)).toEqual({
      preview: "below",
      fields: "closed",
      canPin: false,
    });
    expect(registry.get(model.panels)).toBe(panels);
  });

  it("opens and closes the Fields Panel popover from the Fields action, at any view size", () => {
    const viewSize = Atom.make<ViewSize | null>({ width: 1200, height: 800 });
    using opened = open({ viewSize });
    const { registry, model } = opened;
    expect(registry.get(model.fieldsAction)).toBe("closed");
    registry.set(model.fieldsAction, undefined);
    expect(registry.get(model.fieldsAction)).toBe("popover");
    expect(registry.get(model.placement).fields).toBe("popover");
    registry.set(viewSize, { width: 320, height: 600 });
    expect(registry.get(model.placement).fields).toBe("popover");
    registry.set(model.fieldsAction, undefined);
    expect(registry.get(model.fieldsPanel)).toBe("closed");
    registry.set(viewSize, { width: 1200, height: 800 });
    expect(registry.get(model.placement).fields).toBe("closed");
  });
});

describe("the focus of the Fields Panel", () => {
  it.each([
    {
      pending: false,
      moment: "open",
      search: true,
      holder: "free",
      move: null,
    },
    {
      pending: true,
      moment: "open",
      search: true,
      holder: "other",
      move: "search",
    },
    {
      pending: true,
      moment: "open",
      search: false,
      holder: "other",
      move: "pin",
    },
    {
      pending: true,
      moment: "search",
      search: true,
      holder: "pin",
      move: "search",
    },
    {
      pending: true,
      moment: "search",
      search: true,
      holder: "free",
      move: "search",
    },
    {
      pending: true,
      moment: "search",
      search: true,
      holder: "other",
      move: null,
    },
    {
      pending: false,
      moment: "search",
      search: true,
      holder: "pin",
      move: null,
    },
  ] as const)(
    "moves to $move when the panel's search is asked for at $moment, with the focus $holder",
    ({ pending, moment, search, holder, move }) => {
      expect(fieldsFocusMove(pending, { moment, search, holder })).toBe(move);
    },
  );

  it("asks for the search when the Fields action opens the popover, and forgets it when the popover closes", () => {
    const viewSize = Atom.make<ViewSize | null>({ width: 1200, height: 800 });
    using opened = open({ viewSize });
    const { registry, model } = opened;
    registry.set(model.fieldsAction, undefined);
    expect(registry.get(model.fieldsFocus)).toBe(true);
    registry.set(model.fieldsAction, undefined);
    expect(registry.get(model.fieldsFocus)).toBe(false);
  });

  it("waits on the pin while the Item loads, and gives the focus to the search when it comes", () => {
    const viewSize = Atom.make<ViewSize | null>({ width: 1200, height: 800 });
    using opened = open({ viewSize });
    const { registry, model } = opened;
    registry.set(model.fieldsAction, undefined);
    expect(
      moveFieldsFocus(registry, model, { moment: "open", search: false }),
    ).toBe("pin");
    expect(registry.get(model.fieldsFocus)).toBe(true);
    expect(
      moveFieldsFocus(registry, model, { moment: "search", holder: "pin" }),
    ).toBe("search");
    expect(registry.get(model.fieldsFocus)).toBe(false);
  });

  it("keeps the search request when the pin docks the open popover", () => {
    const viewSize = Atom.make<ViewSize | null>({ width: 1200, height: 800 });
    using opened = open({ viewSize });
    const { registry, model } = opened;
    registry.set(model.fieldsAction, undefined);
    registry.set(model.fieldsPin, undefined);
    expect(registry.get(model.placement).fields).toBe("docked");
    expect(registry.get(model.fieldsFocus)).toBe(true);
  });

  it("leaves the focus where the researcher moved it while the Item loaded", () => {
    const viewSize = Atom.make<ViewSize | null>({ width: 1200, height: 800 });
    using opened = open({ viewSize });
    const { registry, model } = opened;
    registry.set(model.fieldsAction, undefined);
    moveFieldsFocus(registry, model, { moment: "open", search: false });
    expect(
      moveFieldsFocus(registry, model, { moment: "search", holder: "other" }),
    ).toBe(null);
    expect(
      moveFieldsFocus(registry, model, { moment: "search", holder: "pin" }),
    ).toBe(null);
  });
});

describe("the annotation result", () => {
  it("is the render's result while it is for the chosen example", async () => {
    using opened = open();
    const { registry, model, host } = opened;
    registry.update(model.view, chooseItem(CHOICE));
    load(opened);
    registry.update(model.choices, chooseAnnotation(SAMPLE_ANNOTATIONS[1]!.id));
    registry.set(model.scheduler.run, undefined);
    (await started(host)).answer({});
    await whenAtom(
      registry,
      model.scheduler.state,
      ({ result }) => result !== null,
    );
    expect(registry.get(model.annotationResult)).toBe(
      registry.get(model.scheduler.state).result,
    );
    registry.update(model.choices, chooseAnnotation(SAMPLE_ANNOTATIONS[2]!.id));
    expect(registry.get(model.annotationResult)).toBeNull();
  });
});

describe("the reader's choices", () => {
  it("names a Sample Annotation alone, with its own paper, while no Item is chosen", () => {
    using opened = open();
    const { registry, model } = opened;
    const sample = SAMPLE_ANNOTATIONS[2]!;
    registry.update(model.choices, chooseAnnotation(sample.id));
    expect(registry.get(model.examples)).toEqual({
      current: [],
      example: sample,
    });
    expect(registry.get(model.snapshot)?.item.indexedKey).toBe(
      (sample.root.parentItem as { indexedKey: string }).indexedKey,
    );
  });

  it("offers a chosen Item's annotations once its data is read, and the first when the id is not its own", () => {
    using opened = open();
    const { registry, model } = opened;
    registry.update(model.view, chooseItem(CHOICE));
    registry.update(model.choices, chooseAnnotation("missing"));
    expect(registry.get(model.examples)).toEqual({
      current: [],
      example: null,
    });
    load(opened);
    const { current, example } = registry.get(model.examples);
    expect(current.length).toBe(PAPER.roots.annotations.length);
    expect(example).toBe(current[0] ?? SAMPLE_ANNOTATIONS[0]);
  });

  it("reads no Citation set or partial for a Profile", () => {
    using opened = open();
    const { registry, model } = opened;
    expect(registry.get(model.citation)).toBeNull();
    expect(registry.get(model.partial)).toBeNull();
  });

  it("keeps the same Citation set when another choice changes", () => {
    using opened = open({ kind: "citation" });
    const { registry, model } = opened;
    const before = registry.get(model.citation);
    registry.update(model.choices, setPreview({ showMarkdown: true }));
    registry.update(model.choices, chooseAnnotation(SAMPLE_ANNOTATIONS[1]!.id));
    expect(registry.get(model.citation)).toBe(before);
  });

  it("stands the built-in Citation example down when the reader picks an Item for a citation", () => {
    using opened = open({ kind: "citation" });
    const { registry, model } = opened;
    registry.update(model.view, setRoot("citation"));
    registry.set(model.pick, CHOICE);
    expect(registry.get(model.item)).toEqual(CHOICE);
    expect(registry.get(model.choices).citationExample).toBeNull();
  });

  it("keeps the built-in Citation example when the reader picks an Item elsewhere", () => {
    using opened = open();
    const { registry, model } = opened;
    registry.set(model.pick, CHOICE);
    expect(registry.get(model.choices).citationExample).toBe("one-item");
  });

  it("renders the source of the controller in use, after an edit and a replacement", async () => {
    using opened = open();
    const { registry, model, editor, host, controller } = opened;
    load(opened);
    noteEdit(controller, "Edited ");
    registry.set(model.scheduler.run, undefined);
    await started(host);
    expect(host.renders).toHaveLength(1);
    expect(host.renders[0]!.request.source).toContain("Edited ");

    editor.attach(new WorkbenchDocumentController("Replaced"));
    registry.set(model.scheduler.run, undefined);
    await started(host);
    expect(host.renders).toHaveLength(2);
    expect(host.renders[1]!.request.source).toBe("Replaced");
  });

  it("interrupts the render in flight when the editor goes and the host keeps the registry", async () => {
    using opened = open();
    const { registry, model, editor, host } = opened;
    load(opened);
    registry.set(model.scheduler.run, undefined);
    await started(host);
    expect(host.renders).toHaveLength(1);
    editor[Symbol.dispose]();
    await host.renders[0]!.interruption;
  });

  it("disposes the registry it made, which interrupts the render in flight", async () => {
    const host = fakeHost();
    const data = itemData();
    const editor = createWorkbenchEditor({
      host,
      controller: new WorkbenchDocumentController(DEFAULT_PROFILE_SOURCE),
      runtime: TEST_RUNTIME,
      itemData: () => data,
    });
    const { registry, model } = editor;
    registry.update(data, (held) => ({ ...held, snapshot: PAPER }));
    registry.set(model.scheduler.run, undefined);
    await started(host);
    expect(host.renders).toHaveLength(1);
    editor[Symbol.dispose]();
    expect(host.renders[0]!.interrupted).toBe(true);
    expect(() => registry.set(model.scheduler.run, undefined)).toThrow(
      "registry is disposed",
    );
  });
});
