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

const { editorMode } = vi.hoisted(() => ({
  editorMode: { livePreview: false },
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
          workspace: { trigger: () => undefined },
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
import { editorInfoField, editorLivePreviewField } from "obsidian";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import type {
  CitekeyResolution,
  SnapshotItem,
} from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import type { CitekeyEditorHandlers, ResolveCitekey } from "./extension.ts";
import {
  pendingScans,
  scanned,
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

import { readingSource } from "#obsidian/citation-text/reading-source.ts";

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
    parse: async (text) => scanNote(text),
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
          parse: async (text) => scanNote(text),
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

describe("citekeyEditorExtension citation widgets", () => {
  const requests: CitationHoverRequest[] = [];

  beforeEach(() => {
    requests.length = 0;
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
      bibliography: null,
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
    {
      extension = [],
      parse,
    }: { extension?: Extension; parse?: CitekeyEditorHandlers["parse"] } = {},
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
          citekeyEditorExtension({
            ...lookupHandlers({
              open: () => undefined,
              showPopover: Option.some((request) => requests.push(request)),
              hoverPreferences: () => hover(),
              hoverNotePath: () => NOTE_PATH,
              workspace: { trigger: () => {} },
              resolveCitekey: () => unique(DOE_KEY),
              navigationEnabled: () => false,
              showFormatted: () => true,
              citationText,
            }),
            ...(parse && { parse }),
          }),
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

    const source = "[@doe2024, p. 825]";
    const page = rendered("Doe (2024, 825)");
    using renders = recordInlineRenders();
    using edited = await viewWithCitationText("\n\nEvidence.", () => null, {
      parse: async (text) => {
        const { citations } = scanNote(text);
        return {
          citations,
          preview: (publish) =>
            publish({
              placement: readingSource(text, citations),
              formatted: new Map([[source, occurrences(page)]]),
              entrySerials: false,
              summaries: new Map([[DOE_KEY, "Doe (2024)"]]),
              lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
              literalWorks: new Map([["doe2024", DOE_KEY]]),
            }),
        };
      },
    });
    edited.dispatch({
      changes: { from: 0, insert: source },
      selection: { anchor: source.length + 2 },
      userEvent: "input.paste",
    });
    await pendingScans.get(edited);
    expect(renders.in(edited.dom)).toEqual([page.content]);
    edited.dispatch({
      changes: { from: edited.state.doc.length, insert: " More" },
    });
    await pendingScans.get(edited);
    expect(renders.in(edited.dom)).toEqual([page.content]);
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
        bibliography: null,
        entrySerials: false,
        summaries: new Map([[DOE_KEY, text]]),
        lookup: lookupForWorks(new Map([["doe2024", DOE_KEY]])),
        literalWorks: new Map([["doe2024", DOE_KEY]]),
      });
    let held: Held<DocumentCitations> | null = read("Doe (2024)");
    using view = await viewWithCitationText(doc, () => held, {
      extension: htmlWidget(doc, "<mark>[@doe2024]</mark>"),
    });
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
        bibliography: null,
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
});

describe("citekeyEditorExtension work for each key", () => {
  function countedView(lines: number) {
    const counts = { rebuilds: 0, requested: [] as number[] };
    const extension = citekeyEditorExtension({
      parse: async (text) => scanNote(text),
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
