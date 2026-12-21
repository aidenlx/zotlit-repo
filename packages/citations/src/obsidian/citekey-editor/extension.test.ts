// @vitest-environment happy-dom
import { EditorState } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lookupAnswer,
  lookupForWorks,
} from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

const { editorMode, hoverLinks } = vi.hoisted(() => ({
  editorMode: { livePreview: false },
  hoverLinks: [] as [event: string, link: Record<string, unknown>][],
}));

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("obsidian")>();
  const { StateField } = await import("@codemirror/state");
  return {
    ...actual,
    editorInfoField: StateField.define({
      create: () => ({
        file: { path: "note.md" },
        app: {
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
import { defaults } from "#__fixtures__/settings.ts";
import {
  CITEKEY_HOVER_SOURCE,
  hoverPreferences,
} from "#obsidian/citekey-navigation/index.ts";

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

const ambiguous: CitekeyResolution = {
  kind: "ambiguous",
  candidates: [item("DOE22345"), item("DOE22346", 2)],
};

const missing: CitekeyResolution = { kind: "missing" };

const hover = (
  overrides: Partial<HoverPreferences> = {},
): HoverPreferences => ({ ...hoverPreferences(defaults), ...overrides });

const stateOf = (doc: string): EditorState => EditorState.create({ doc });

function heldRead(value: DocumentCitations): Held<DocumentCitations> {
  return { value, status: "fresh", settled: Promise.resolve(value) };
}

function lookupHandlers(
  handlers: Omit<CitekeyEditorHandlers, "observeLookup"> & {
    resolveCitekey: ResolveCitekey;
  },
): CitekeyEditorHandlers {
  const { resolveCitekey, ...rest } = handlers;
  return {
    ...rest,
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
  vi.spyOn(view, "viewport", "get").mockReturnValue({ from: 0, to: 0 });
  await lookupObservationsDelivered();
  return Object.assign(view, { [Symbol.dispose]: () => view.destroy() });
}

const LINE = stateOf("See @doe2024 here.");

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

  it("reads the line the position falls on", () => {
    const doc = stateOf("@first\n@second");
    expect(citekeyAtPos(doc, 2)).toBe("first");
    expect(citekeyAtPos(doc, 9)).toBe("second");
  });

  it("answers with nothing on plain text", () => {
    expect(citekeyAtPos(stateOf("plain text only"), 3)).toBeNull();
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
          open: () => undefined,
          showPopover: () => undefined,
          hoverPreferences: () => hover(),
          hoverNotePath: () => null,
          workspace: { trigger: () => {} },
          observeLookup: (changed) =>
            lookupObservation(
              async ({ citekeys = [] }) => {
                requests.push([...citekeys]);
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
    expect(requests).toEqual([["first"]]);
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

  it("adds literal resolved and unresolved citation-key hooks in Source mode", async () => {
    editorMode.livePreview = false;
    using view = await editorView({
      parent: document.body,
      state: EditorState.create({
        doc: "@resolved and @unresolved",
        extensions: citekeyEditorExtension(
          lookupHandlers({
            open: () => undefined,
            showPopover: () => undefined,
            hoverPreferences: () => hover(),
            hoverNotePath: () => NOTE_PATH,
            workspace: { trigger: () => {} },
            resolveCitekey: (citekey) =>
              citekey === "resolved" ? unique(DOE_KEY) : missing,
            navigationEnabled: () => true,
            showFormatted: () => true,
            citationText: () => null,
          }),
        ),
      }),
    });

    expect(
      view.posAtDOM(view.dom.querySelector(`.${themeHook.citationKey}`)!),
    ).toBe(0);
    expect(
      view.posAtDOM(
        view.dom.querySelector(`.${themeHook.citationKeyUnresolved}`)!,
      ),
    ).toBe(14);
  });

  it("keeps a pending citation key neutral in Source mode", async () => {
    editorMode.livePreview = false;
    using view = await editorView({
      parent: document.body,
      state: EditorState.create({
        doc: "@pending",
        extensions: citekeyEditorExtension(
          lookupHandlers({
            open: () => undefined,
            showPopover: () => undefined,
            hoverPreferences: () => hover(),
            hoverNotePath: () => null,
            workspace: { trigger: () => {} },
            resolveCitekey: () => null,
            navigationEnabled: () => true,
            showFormatted: () => true,
            citationText: () => null,
          }),
        ),
      }),
    });

    const marked = view.dom.querySelector(`.${themeHook.citationKeyPending}`);
    expect(marked).not.toBeNull();
    expect(view.posAtDOM(marked!)).toBe(0);
    expect(
      view.dom.querySelector(`.${themeHook.citationKeyUnresolved}`),
    ).toBeNull();
  });

  it("adds the literal ambiguous citation-key hook in both editor modes", async () => {
    for (const livePreviewMode of [false, true]) {
      editorMode.livePreview = livePreviewMode;
      const doc = "@ambiguous and @unresolved";
      using view = await editorView({
        parent: document.body,
        state: EditorState.create({
          doc,
          extensions: citekeyEditorExtension(
            lookupHandlers({
              open: () => undefined,
              showPopover: () => undefined,
              hoverPreferences: () => hover(),
              hoverNotePath: () => NOTE_PATH,
              workspace: { trigger: () => {} },
              resolveCitekey: (citekey) =>
                citekey === "ambiguous" ? ambiguous : missing,
              navigationEnabled: () => true,
              showFormatted: () => true,
              citationText: () => null,
            }),
          ),
        }),
      });

      const marked = view.dom.querySelector(
        `.${themeHook.citationKeyAmbiguous}`,
      );
      expect(marked).not.toBeNull();
      expect(view.posAtDOM(marked!)).toBe(0);
      expect(
        view.dom.querySelector(
          `.${themeHook.citationKey}.${themeHook.citationKeyAmbiguous}`,
        ),
      ).toBe(marked);
      expect(
        view.dom.querySelector(
          `.${themeHook.citationKeyAmbiguous}.${themeHook.citationKeyUnresolved}`,
        ),
      ).toBeNull();
      expect(
        view.posAtDOM(
          view.dom.querySelector(`.${themeHook.citationKeyUnresolved}`)!,
        ),
      ).toBe(doc.indexOf("@unresolved"));
      expect(view.state.doc.toString()).toBe(doc);
    }
  });

  it("states the marked key's click when the setting turns off", async () => {
    editorMode.livePreview = true;
    let navigationEnabled = true;
    using view = await editorView({
      parent: document.body,
      state: EditorState.create({
        doc: "@resolved and @unresolved",
        extensions: citekeyEditorExtension(
          lookupHandlers({
            open: () => undefined,
            showPopover: () => undefined,
            hoverPreferences: () => hover(),
            hoverNotePath: () => NOTE_PATH,
            workspace: { trigger: () => {} },
            resolveCitekey: (citekey) =>
              citekey === "resolved" ? unique(DOE_KEY) : missing,
            navigationEnabled: () => navigationEnabled,
            showFormatted: () => false,
            citationText: () => null,
          }),
        ),
      }),
    });
    const marks = (): (string | undefined)[] =>
      [
        ...view.dom.querySelectorAll<HTMLElement>(`.${themeHook.citationKey}`),
      ].map((element) => element.dataset.ztClick);

    expect(marks()).toEqual([undefined, undefined]);

    navigationEnabled = false;
    vi.spyOn(view, "viewport", "get").mockReturnValue({ from: 0, to: 0 });
    view.dispatch({ effects: citekeyDecorationsChanged.of(undefined) });

    expect(marks()).toEqual(["edit", "edit"]);
  });

  it("leaves a formatted citation's click alone when the setting turns off", async () => {
    editorMode.livePreview = true;
    let navigationEnabled = true;
    const opened: string[] = [];
    const requests: CitationHoverRequest[] = [];
    const formatted = rendered("Doe (2024)");
    using view = await editorView({
      parent: document.body,
      state: EditorState.create({
        doc: "[@doe2024]",
        extensions: [
          editorInfoField,
          editorLivePreviewField,
          citekeyEditorExtension(
            lookupHandlers({
              open: (citekey) => opened.push(citekey),
              showPopover: (request) => requests.push(request),
              hoverPreferences: () => hover(),
              hoverNotePath: () => NOTE_PATH,
              workspace: { trigger: () => {} },
              resolveCitekey: () => unique(DOE_KEY),
              navigationEnabled: () => navigationEnabled,
              showFormatted: () => true,
              citationText: () =>
                heldRead({
                  formatted: new Map([["[@doe2024]", occurrences(formatted)]]),
                  entrySerials: false,
                  summaries: new Map([[DOE_KEY, "Doe (2024)"]]),
                  lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
                  literalWorks: new Map([["doe2024", DOE_KEY]]),
                }),
            }),
          ),
        ],
      }),
    });

    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;
    drawn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(opened).toEqual(["doe2024"]);
    expect(drawn.dataset.ztClick).toBe("open");

    navigationEnabled = false;
    vi.spyOn(view, "viewport", "get").mockReturnValue({ from: 0, to: 0 });
    view.dispatch({ effects: citekeyDecorationsChanged.of(undefined) });
    const closed = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;
    closed.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(opened).toEqual(["doe2024"]);
    expect(requests).toEqual([]);
    expect(closed.dataset.ztClick).toBe("edit");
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
              showPopover: (request) => requests.push(request),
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

  it("hovers once while the pointer moves inside one marked key", async () => {
    const requests: CitationHoverRequest[] = [];
    using view = await sourceView(requests);
    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);
    const targetEl = mark(view);

    targetEl.dispatchEvent(
      new MouseEvent("mouseover", {
        bubbles: true,
        relatedTarget: targetEl.firstChild,
      }),
    );

    expect(requests).toEqual([]);
  });

  it("asks for the page preview under the shared source id", async () => {
    const requests: CitationHoverRequest[] = [];
    using view = await sourceView(requests, {
      preferences: hover({ action: "page-preview" }),
    });

    mark(view).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(requests).toEqual([]);
    expect(hoverLinks).toHaveLength(1);
    expect(hoverLinks[0]?.[0]).toBe("hover-link");
    expect(hoverLinks[0]?.[1]).toMatchObject({
      targetEl: mark(view),
      linktext: NOTE_PATH,
      sourcePath: "note.md",
      source: CITEKEY_HOVER_SOURCE,
    });
  });

  it("previews nothing for a key naming zero or several notes", async () => {
    const requests: CitationHoverRequest[] = [];
    using view = await sourceView(requests, {
      preferences: hover({ action: "page-preview" }),
      notePath: null,
    });

    mark(view).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(hoverLinks).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("adds no hover result at all while the Hover action is off", async () => {
    const requests: CitationHoverRequest[] = [];
    using view = await sourceView(requests, {
      preferences: hover({ action: "off" }),
    });
    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);

    mark(view).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(requests).toEqual([]);
    expect(hoverLinks).toEqual([]);
  });

  it("shows the marked key's popover while Citekey Navigation is off", async () => {
    const requests: CitationHoverRequest[] = [];
    using view = await sourceView(requests, { navigationEnabled: false });
    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);

    mark(view).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      targetEl: mark(view),
      works: [{ citekey: "doe2024", indexedKey: DOE_KEY }],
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
    citationText: () => Held<DocumentCitations>,
  ) {
    editorMode.livePreview = true;
    return editorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        extensions: [
          editorInfoField,
          editorLivePreviewField,
          citekeyEditorExtension(
            lookupHandlers({
              open: (citekey, pane) => opened.push([citekey, pane]),
              showPopover: (request) => requests.push(request),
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

  it("keeps a failed held citation's native hover on the Item its text describes", async () => {
    editorMode.livePreview = true;
    const document: DocumentCitations = {
      formatted: new Map([["[@doe2024]", occurrences(rendered("Doe (2024)"))]]),
      entrySerials: false,
      summaries: new Map([[DOE_KEY, "Doe (2024)"]]),
      lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
      literalWorks: new Map([["doe2024", DOE_KEY]]),
    };
    using view = await editorView({
      parent: globalThis.document.body,
      state: EditorState.create({
        doc: "[@doe2024]",
        extensions: [
          editorInfoField,
          editorLivePreviewField,
          citekeyEditorExtension(
            lookupHandlers({
              open: () => undefined,
              showPopover: () => undefined,
              hoverPreferences: () => hover({ action: "page-preview" }),
              hoverNotePath: (citekey, answer) => {
                const resolved = answer?.resolve(citekey);
                return resolved?.kind === "unique"
                  ? `lit/${resolved.item.indexedKey}.md`
                  : null;
              },
              workspace: { trigger: () => undefined },
              resolveCitekey: () => unique("NEXT2345"),
              navigationEnabled: () => false,
              showFormatted: () => true,
              citationText: () => ({ ...heldRead(document), status: "failed" }),
            }),
          ),
        ],
      }),
    });
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;

    drawn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(hoverLinks.at(-1)).toEqual([
      "hover-link",
      expect.objectContaining({ linktext: `lit/${DOE_KEY}.md` }),
    ]);
  });

  it("shows the formatted citation the shared renderer draws", async () => {
    using renders = recordInlineRenders();
    using view = await viewOf("[@doe2024]");

    expect(renders.in(view.dom)).toEqual([rendered("Doe (2024)").content]);
  });

  it("shows each occurrence the text held for its own document offset", async () => {
    using renders = recordInlineRenders();
    using view = await viewOf(
      "One [@doe2024] and [@doe2024].",
      new Map([
        [
          "[@doe2024]",
          [
            { start: 4, text: rendered("Doe (2024)"), serials: [] },
            { start: 19, text: rendered("ibid"), serials: [] },
          ],
        ],
      ]),
    );

    expect(
      [...view.dom.querySelectorAll(`.${themeHook.citation}`)].map((element) =>
        renders.latest(element),
      ),
    ).toEqual([rendered("Doe (2024)").content, rendered("ibid").content]);
  });

  it("keeps the drawn citation while an edit lands away from it", async () => {
    using view = await viewOf("[@doe2024] tail");
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;
    expect(drawn).not.toBeNull();

    view.dispatch({
      changes: { from: view.state.doc.length, insert: " more" },
    });

    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBe(drawn);
  });

  it("keeps the drawn citation only while a moved occurrence reads the same", async () => {
    let held = heldRead({
      formatted: new Map([
        ["[@doe2024]", occurrences(rendered("Doe (2024)"), 3)],
      ]),
      entrySerials: false,
      summaries: new Map([[DOE_KEY, "Doe (2024)"]]),
      lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
      literalWorks: new Map([["doe2024", DOE_KEY]]),
    });
    using view = await viewWithCitationText("Hi [@doe2024]", () => held);
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;

    view.dispatch({ changes: { from: 0, insert: "Before " } });
    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBe(drawn);

    held = heldRead({
      formatted: new Map([
        ["[@doe2024]", occurrences(rendered("Doe (2024)"), 10)],
      ]),
      entrySerials: false,
      summaries: new Map([[DOE_KEY, "Doe (2024)"]]),
      lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
      literalWorks: new Map([["doe2024", DOE_KEY]]),
    });
    vi.spyOn(view, "viewport", "get").mockReturnValue({ from: 0, to: 0 });
    view.dispatch({ effects: citekeyDecorationsChanged.of(undefined) });

    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBe(drawn);
    drawn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(requests[0]?.shown?.at).toEqual({ kind: "offset", start: 10 });

    held = heldRead({
      formatted: new Map([
        ["[@doe2024]", occurrences(rendered("Roe (2025)"), 10)],
      ]),
      entrySerials: false,
      summaries: new Map([[DOE_KEY, "Roe (2025)"]]),
      lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
      literalWorks: new Map([["doe2024", DOE_KEY]]),
    });
    view.dispatch({ effects: citekeyDecorationsChanged.of(undefined) });

    expect(view.dom.querySelector(`.${themeHook.citation}`)).not.toBe(drawn);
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
              showPopover: () => undefined,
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

  it("shows the drawn citation's popover while Citekey Navigation is off", async () => {
    using view = await viewOf("[@doe2024]");
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;

    drawn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      targetEl: drawn,
      works: [{ citekey: "doe2024", indexedKey: DOE_KEY }],
    });
  });

  it("leaves the drawn citation's plain click to the caret while Citekey Navigation is off", async () => {
    using view = await viewOf("[@doe2024]");
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;
    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });

    drawn.dispatchEvent(down);
    drawn.dispatchEvent(event);

    expect(opened).toEqual([]);
    expect(requests).toEqual([]);
    expect(down.defaultPrevented).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(drawn.dataset.ztClick).toBe("edit");
  });

  it("keeps the drawn citation's Mod-mousedown from the editor", async () => {
    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);
    vi.spyOn(Keymap, "isModEvent").mockReturnValue("tab");
    using view = await viewOf("[@doe2024] tail");
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;
    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
      ctrlKey: true,
    });

    drawn.dispatchEvent(down);

    expect(down.defaultPrevented).toBe(false);
  });

  it("opens the work a Mod-click names while Citekey Navigation is off", async () => {
    vi.spyOn(Keymap, "isModifier").mockReturnValue(true);
    vi.spyOn(Keymap, "isModEvent").mockReturnValue("tab");
    using view = await viewOf("[@doe2024]");
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;

    drawn.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );

    expect(requests).toEqual([]);
    expect(opened).toEqual([["doe2024", "tab"]]);
  });

  it("leaves a middle click on the drawn citation inert", async () => {
    using view = await viewOf("[@doe2024]");
    const drawn = view.dom.querySelector<HTMLElement>(
      `.${themeHook.citation}`,
    )!;

    drawn.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 1 }),
    );
    drawn.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 1 }));

    expect(requests).toEqual([]);
    expect(opened).toEqual([]);
  });
});

describe("citekeyEditorExtension work for each key", () => {
  function countedView(lines: number) {
    const counts = { rebuilds: 0, requested: [] as number[] };
    const extension = citekeyEditorExtension({
      open: () => undefined,
      showPopover: () => undefined,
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

  it.each([100, 10_000])(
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

  it.each([100, 10_000])(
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
