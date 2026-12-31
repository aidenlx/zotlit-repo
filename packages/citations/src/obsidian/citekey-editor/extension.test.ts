import type { Extension } from "@codemirror/state";
import { EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { Option } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lookupAnswer,
  lookupForWorks,
} from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

// @vitest-environment happy-dom
import { scanNote } from "#worker/citation-index/scan-note.ts";

const { editorMode, hoverLinks } = vi.hoisted(() => ({
  editorMode: { livePreview: false },
  hoverLinks: [] as [event: string, link: Record<string, unknown>][],
}));

vi.mock("@codemirror/language", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@codemirror/language")>();
  // Obsidian adds this property to the package.
  return { ...actual, tokenClassNodeProp: actual.foldNodeProp };
});

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("obsidian")>();
  const { StateField } = await import("@codemirror/state");
  return {
    ...actual,
    editorInfoField: StateField.define({
      create: () => ({
        file: { path: "note.md" },
        app: {
          metadataCache: { getFirstLinkpathDest: () => null },
          workspace: {
            trigger: (event: string, link: Record<string, unknown>) =>
              hoverLinks.push([event, link]),
          },
        },
      }),
      update: (value) => value,
    }),
    editorLivePreviewField: StateField.define({
      create: () => editorMode.livePreview,
      update: (value) => value,
    }),
  };
});

import type {
  DocumentCitations,
  FormattedOccurrence,
} from "#obsidian/citation-text/present.ts";
import type {
  CitationHoverRequest,
  HoverPreferences,
} from "#obsidian/citekey-navigation/index.ts";
import { editorInfoField, editorLivePreviewField, Keymap } from "obsidian";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import type {
  CitekeyResolution,
  SnapshotItem,
} from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import type { CitekeyEditorHandlers, ResolveCitekey } from "./extension.ts";
import {
  citationGroups,
  scanned,
  citekeyAtPos,
  citekeyDecorationsChanged,
  citekeyEditorExtension,
} from "./extension.ts";

import {
  lookupObservation,
  lookupObservationsDelivered,
} from "#__fixtures__/citation-index/citation-lookup.ts";
import { occurrences, rendered } from "#__fixtures__/citation-text.ts";
import { recordInlineRenders } from "#__fixtures__/citation-text/rendering.ts";
import { HtmlWidget, completeSyntaxTree } from "#__fixtures__/html-widget.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { hoverPreferences } from "#obsidian/citekey-navigation/index.ts";

const DOE_KEY = "DOE22345";

const NOTE_PATH = "lit/doe2024.md";

const item = (indexedKey: string, itemID = 1): SnapshotItem => ({
  itemID,
  libraryID: 1,
  key: indexedKey,
  indexedKey,
});

const unique = (indexedKey: string): CitekeyResolution => ({
  kind: "unique",
  item: item(indexedKey),
});

const missing: CitekeyResolution = { kind: "missing" };

const hover = (
  overrides: Partial<HoverPreferences> = {},
): HoverPreferences => ({ ...hoverPreferences(defaults), ...overrides });

import { citationRanges } from "./decorate.ts";

function heldRead(value: DocumentCitations): Held<DocumentCitations> {
  return { value, status: "fresh", settled: Promise.resolve(value) };
}

function lookupHandlers(
  handlers: Omit<CitekeyEditorHandlers, "observeLookup" | "parse"> & {
    resolveCitekey: ResolveCitekey;
  },
): CitekeyEditorHandlers {
  const { resolveCitekey, ...rest } = handlers;
  return {
    ...rest,
    parse: async (text) => scanNote(text).citations,
    observeLookup: (changed) =>
      lookupObservation(
        async ({ citekeys = [] }) =>
          lookupAnswer(
            Object.fromEntries(
              citekeys.map((citekey) => {
                const resolution = resolveCitekey(citekey);
                if (resolution === null)
                  throw new Error("Citation lookup unavailable");
                return [citekey, resolution];
              }),
            ),
          ),
        changed,
        () => undefined,
      ),
  };
}

async function editorView(
  options: ConstructorParameters<typeof EditorView>[0],
) {
  const view = new EditorView(options);
  completeSyntaxTree(view);
  await lookupObservationsDelivered();
  return Object.assign(view, { [Symbol.dispose]: () => view.destroy() });
}

function htmlWidget(doc: string, html: string): Extension {
  const from = doc.indexOf(html);
  const widget = new HtmlWidget(html);
  return StateField.define({
    create: () =>
      Decoration.set(
        Decoration.replace({ widget }).range(from, from + html.length),
      ),
    // Obsidian shows the source of the element that the selection touches.
    update: (set, tr) => (tr.selection ? Decoration.none : set.map(tr.changes)),
    provide: (field) => EditorView.decorations.from(field),
  });
}

const lineText = "See @doe2024 here.";
const LINE = EditorState.create({
  doc: lineText,
  extensions: citationGroups.init(() =>
    citationRanges(lineText, scanNote(lineText).citations),
  ),
});

describe("citekeyAtPos", () => {
  it("answers with the key the position sits inside", () => {
    expect(citekeyAtPos(LINE, 8)).toBe("doe2024");
  });

  it("counts either boundary as inside, as Obsidian's token lookup does", () => {
    expect(citekeyAtPos(LINE, 4)).toBe("doe2024");
    expect(citekeyAtPos(LINE, 12)).toBe("doe2024");
  });

  it("answers with nothing past either boundary", () => {
    expect(citekeyAtPos(LINE, 3)).toBeNull();
    expect(citekeyAtPos(LINE, 13)).toBeNull();
  });
});

describe("citekeyEditorExtension theme hooks", () => {
  it("replaces its lookup request with the visible citekeys and releases it on close", async () => {
    const requests: string[][] = [];
    let disposed = 0;
    const next = Promise.withResolvers<ReturnType<typeof lookupAnswer>>();
    editorMode.livePreview = false;
    using view = await editorView({
      parent: document.body,
      state: EditorState.create({
        doc: "@first",
        extensions: citekeyEditorExtension({
          parse: async (text) => scanNote(text).citations,
          open: () => undefined,
          showPopover: Option.none(),
          hoverPreferences: () => hover(),
          hoverNotePath: () => null,
          workspace: { trigger: () => {} },
          observeLookup: (changed) =>
            lookupObservation(
              async ({ citekeys = [] }) => {
                if (citekeys.length > 0) requests.push([...citekeys]);
                return citekeys.includes("first")
                  ? lookupAnswer({ first: unique(DOE_KEY) })
                  : next.promise;
              },
              changed,
              () => {
                disposed += 1;
              },
            ),
          navigationEnabled: () => true,
          showFormatted: () => false,
          citationText: () => null,
        }),
      }),
    });
    await vi.waitFor(() => expect(requests).toEqual([["first"]]));
    expect(
      view.posAtDOM(view.dom.querySelector(`.${themeHook.citationKey}`)!),
    ).toBe(0);
    expect(
      view.dom.querySelector(`.${themeHook.citationKeyPending}`),
    ).toBeNull();

    vi.spyOn(view, "viewport", "get").mockReturnValue({ from: 0, to: 0 });
    view.dispatch({ changes: { from: 1, to: 6, insert: "second" } });
    await Promise.resolve();
    expect(
      view.posAtDOM(
        view.dom.querySelector(`.${themeHook.citationKeyPending}`)!,
      ),
    ).toBe(0);
    await vi.waitFor(() => expect(requests).toEqual([["first"], ["second"]]));
    next.resolve(lookupAnswer({ second: missing }));
    await vi.waitFor(() =>
      expect(
        view.posAtDOM(
          view.dom.querySelector(`.${themeHook.citationKeyUnresolved}`)!,
        ),
      ).toBe(0),
    );

    view.destroy();
    expect(disposed).toBe(1);
  });
});

describe("citekeyEditorExtension delegated hover", () => {
  async function sourceView(
    requests: CitationHoverRequest[],
    {
      preferences = hover(),
      notePath = NOTE_PATH,
      navigationEnabled = true,
    }: {
      preferences?: HoverPreferences;
      notePath?: string | null;
      navigationEnabled?: boolean;
    } = {},
  ) {
    editorMode.livePreview = false;
    const view = await editorView({
      parent: document.body,
      state: EditorState.create({
        doc: "See @doe2024 here.",
        extensions: [
          editorInfoField,
          editorLivePreviewField,
          citekeyEditorExtension(
            lookupHandlers({
              open: () => undefined,
              showPopover: Option.some((request) => requests.push(request)),
              hoverPreferences: () => preferences,
              hoverNotePath: () => notePath,
              workspace: { trigger: () => {} },
              resolveCitekey: () => unique(DOE_KEY),
              navigationEnabled: () => navigationEnabled,
              showFormatted: () => false,
              citationText: () => null,
            }),
          ),
        ],
      }),
    });
    vi.spyOn(view, "posAtCoords").mockReturnValue(8);
    return view;
  }

  const mark = (view: EditorView): HTMLElement =>
    view.dom.querySelector<HTMLElement>(`.${themeHook.citationKey}`)!;

  beforeEach(() => {
    hoverLinks.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("holds the marked key's hover back until Mod is held", async () => {
    const requests: CitationHoverRequest[] = [];
    using view = await sourceView(requests);

    mark(view).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(requests).toEqual([]);

    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);
    mark(view).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      targetEl: mark(view),
      works: [{ citekey: "doe2024", indexedKey: DOE_KEY }],
      sourcePath: "note.md",
    });
  });
});

describe("citekeyEditorExtension citation widgets", () => {
  const requests: CitationHoverRequest[] = [];
  const opened: [citekey: string, pane: unknown][] = [];

  beforeEach(() => {
    requests.length = 0;
    opened.length = 0;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function viewOf(
    doc: string,
    formatted: Map<string, FormattedOccurrence[]> = new Map([
      ["[@doe2024]", occurrences(rendered("Doe (2024)"))],
    ]),
  ) {
    editorMode.livePreview = true;
    const held = heldRead({
      formatted,
      entrySerials: false,
      summaries: new Map([[DOE_KEY, "Doe (2024)"]]),
      lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
      literalWorks: new Map([["doe2024", DOE_KEY]]),
    });
    return viewWithCitationText(doc, () => held);
  }

  function viewWithCitationText(
    doc: string,
    citationText: () => Held<DocumentCitations> | null,
    extension: Extension = [],
  ) {
    editorMode.livePreview = true;
    return editorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        extensions: [
          extension,
          editorInfoField,
          editorLivePreviewField,
          citekeyEditorExtension(
            lookupHandlers({
              open: (citekey, pane) => opened.push([citekey, pane]),
              showPopover: Option.some((request) => requests.push(request)),
              hoverPreferences: () => hover(),
              hoverNotePath: () => NOTE_PATH,
              workspace: { trigger: () => {} },
              resolveCitekey: () => unique(DOE_KEY),
              navigationEnabled: () => false,
              showFormatted: () => true,
              citationText,
            }),
          ),
        ],
      }),
    });
  }

  it("shows the formatted citation the shared renderer draws", async () => {
    using renders = recordInlineRenders();
    using view = await viewOf("[@doe2024]");

    expect(renders.in(view.dom)).toEqual([rendered("Doe (2024)").content]);
  });

  it("replaces a group that crosses a line break", async () => {
    const text = "[see\n@doe2024]";
    using renders = recordInlineRenders();
    using view = await viewOf(
      text,
      new Map([[text, occurrences(rendered("Doe (2024)"))]]),
    );
    await vi.waitFor(() =>
      expect(renders.in(view.dom)).toEqual([rendered("Doe (2024)").content]),
    );
  });
  it("applies a multiline scan even if another transaction arrives before paint", async () => {
    const text = "[see\n@doe2024]";
    using view = await viewOf(
      text,
      new Map([[text, occurrences(rendered("Doe (2024)"))]]),
    );
    await vi.waitFor(() =>
      expect(view.dom.querySelector(`.${themeHook.citation}`)).not.toBeNull(),
    );
    view.dispatch({ effects: scanned.of([]) });
    await lookupObservationsDelivered();
    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBeNull();
    view.dispatch({
      effects: scanned.of(citationRanges(text, scanNote(text).citations)),
    });
    view.dispatch({});
    await lookupObservationsDelivered();
    expect(view.dom.querySelector(`.${themeHook.citation}`)).not.toBeNull();
  });
  it("keeps the drawn citation while an edit lands away from it", async () => {
    using view = await viewOf("[@doe2024] tail");
    await Promise.resolve();
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;
    expect(drawn).not.toBeNull();

    view.dispatch({
      changes: { from: view.state.doc.length, insert: " more" },
    });

    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBe(drawn);
  });

  it("keeps each drawn citation, also in an HTML element, only while a moved occurrence reads the same", async () => {
    const doc = "Hi [@doe2024] <mark>[@doe2024]</mark>";
    const starts = [doc.indexOf("[@"), doc.lastIndexOf("[@")];
    const read = (text: string, moved = 0) =>
      heldRead({
        formatted: new Map([
          [
            "[@doe2024]",
            starts.flatMap((start) =>
              occurrences(rendered(text), start + moved),
            ),
          ],
        ]),
        entrySerials: false,
        summaries: new Map([[DOE_KEY, text]]),
        lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
        literalWorks: new Map([["doe2024", DOE_KEY]]),
      });
    let held: Held<DocumentCitations> | null = read("Doe (2024)");
    using view = await viewWithCitationText(
      doc,
      () => held,
      htmlWidget(doc, "<mark>[@doe2024]</mark>"),
    );
    const citations = () => [
      ...view.dom.querySelectorAll(`.${themeHook.citation}`),
    ];
    const redraw = async (next: typeof held) => {
      held = next;
      view.dispatch({ effects: citekeyDecorationsChanged.of(undefined) });
      await Promise.resolve();
    };
    await Promise.resolve();
    const drawn = citations();
    expect(drawn).toHaveLength(2);

    view.dispatch({ changes: { from: 0, insert: "Before " } });
    await Promise.resolve();
    expect(citations().every((element, i) => element === drawn[i])).toBe(true);

    const moved = "Before ".length;
    await redraw(read("Doe (2024)", moved));

    expect(citations().every((element, i) => element === drawn[i])).toBe(true);
    for (const element of drawn)
      element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(requests.map(({ shown }) => shown?.at)).toEqual(
      starts.map((start) => ({ kind: "offset", start: start + moved })),
    );

    await redraw(read("Roe (2025)", moved));

    expect(citations()).toHaveLength(2);
    expect(citations().some((element) => drawn.includes(element))).toBe(false);

    const element = view.state.doc.toString().indexOf("<mark>");
    view.dispatch({ selection: { anchor: element } });
    await Promise.resolve();

    expect(citations()).toHaveLength(2);

    await redraw(null);

    expect(citations()).toEqual([]);
  });

  it("keeps the citation drawn over a bracket Obsidian hides when a new read redraws it", async () => {
    editorMode.livePreview = true;
    const read = () =>
      heldRead({
        formatted: new Map([
          ["[@doe2024]", occurrences(rendered("Doe (2024)"))],
        ]),
        entrySerials: false,
        summaries: new Map([[DOE_KEY, "Doe (2024)"]]),
        lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
        literalWorks: new Map([["doe2024", DOE_KEY]]),
      });
    let held = read();
    using view = await editorView({
      parent: document.body,
      state: EditorState.create({
        doc: "[@doe2024] tail",
        extensions: [
          EditorView.decorations.of(
            Decoration.set(Decoration.replace({}).range(0, 1)),
          ),
          editorInfoField,
          editorLivePreviewField,
          citekeyEditorExtension(
            lookupHandlers({
              open: () => undefined,
              showPopover: Option.none(),
              hoverPreferences: () => hover(),
              hoverNotePath: () => NOTE_PATH,
              workspace: { trigger: () => {} },
              resolveCitekey: () => unique(DOE_KEY),
              navigationEnabled: () => false,
              showFormatted: () => true,
              citationText: () => held,
            }),
          ),
        ],
      }),
    });
    const initial = view.dom.querySelector(`.${themeHook.citation}`);
    expect(initial).not.toBeNull();

    held = read();
    view.dispatch({ effects: citekeyDecorationsChanged.of(undefined) });

    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBe(initial);
  });

  it("opens the work a Mod-click names while Citekey Navigation is off", async () => {
    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);
    vi.spyOn(Keymap, "isModEvent").mockReturnValue("tab");
    using view = await viewOf("[@doe2024]");
    await Promise.resolve();
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;

    drawn.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );

    expect(requests).toEqual([]);
    expect(opened).toEqual([["doe2024", "tab"]]);
  });

  it("keeps the citation drawn under a click on a note link in it", async () => {
    const source = "[see [[Note]] @doe2024]";
    using view = await viewOf(
      source,
      new Map([
        [
          source,
          occurrences({
            content: [
              {
                t: "Link",
                c: [
                  ["", ["wikilink"], []],
                  [{ t: "Str", c: "Note" }],
                  ["Note", ""],
                ],
              },
            ],
            citations: [],
          }),
        ],
      ]),
    );
    await Promise.resolve();
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;
    // happy-dom fetches the address of a clicked link.
    document.body.addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });
    const press = (target: Element) => {
      for (const type of ["mousedown", "click"])
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true }),
        );
      return view.state.selection.main.head;
    };

    expect(press(drawn.querySelector("a.internal-link")!)).toBe(0);
    expect(drawn.isConnected).toBe(true);
    expect(press(drawn)).not.toBe(0);
  });
});

describe("citekeyEditorExtension work for each key", () => {
  function countedView(lines: number) {
    const counts = { rebuilds: 0, requested: [] as number[] };
    const extension = citekeyEditorExtension({
      parse: async (text) => scanNote(text).citations,
      open: () => undefined,
      showPopover: Option.none(),
      hoverPreferences: () => hover(),
      hoverNotePath: () => null,
      workspace: { trigger: () => {} },
      observeLookup: (changed) =>
        lookupObservation(
          async ({ citekeys = [] }) => {
            counts.requested.push(citekeys.length);
            return lookupAnswer({});
          },
          changed,
          () => undefined,
        ),
      navigationEnabled: () => true,
      showFormatted: () => {
        counts.rebuilds += 1;
        return false;
      },
      citationText: () => null,
    });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: Array.from(
          { length: lines },
          (_, line) => `Line ${line} cites @key${line} here.`,
        ).join("\n"),
        extensions: extension,
      }),
    });
    vi.spyOn(view, "viewport", "get").mockReturnValue({ from: 0, to: 0 });
    vi.spyOn(view, "visibleRanges", "get").mockReturnValue([
      { from: 0, to: view.state.doc.line(40).to },
    ]);
    const marks = () =>
      (view.plugin(extension as never) as { decorations: { size: number } })
        .decorations.size;
    return Object.assign(view, {
      counts,
      marks,
      [Symbol.dispose]: () => view.destroy(),
    });
  }

  const type = (view: EditorView, keys: number) => {
    for (let key = 0; key < keys; key++)
      view.dispatch({
        changes: { from: 0, insert: "x" },
        userEvent: "input.type",
      });
  };

  it.each([10_000])(
    "rebuilds once for each key from the visible lines of a %i-line note",
    async (lines) => {
      using view = countedView(lines);
      await lookupObservationsDelivered();
      view.counts.rebuilds = 0;
      type(view, 10);
      expect(view.counts.rebuilds).toBe(10);
      expect(view.marks()).toBe(40);
      await vi.waitFor(() => expect(view.counts.requested.at(-1)).toBe(40));
    },
  );

  it.each([10_000])(
    "makes no rebuild while an input method composes in a %i-line note",
    async (lines) => {
      using view = countedView(lines);
      await lookupObservationsDelivered();
      vi.spyOn(view, "composing", "get").mockReturnValue(true);
      view.counts.rebuilds = 0;
      type(view, 10);
      expect(view.counts.rebuilds).toBe(0);
    },
  );
});
