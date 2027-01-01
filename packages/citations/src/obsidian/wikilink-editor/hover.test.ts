// @vitest-environment happy-dom
import type { EditorStateConfig, Text } from "@codemirror/state";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { Decoration, EditorView } from "@codemirror/view";
import { Option } from "effect";
import { describe, expect, it, vi } from "vitest";

import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

const { editorMode, tokenClassNodeProp } = vi.hoisted(() => ({
  editorMode: { livePreview: true },
  tokenClassNodeProp: {},
}));

vi.mock("@codemirror/language", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@codemirror/language")>();
  const treeOf = (state: EditorState) => ({
    length: state.doc.length,
    iterate: ({ enter }: { enter: (node: object) => void }) => {
      const text = state.doc.toString();
      const nodes = [];
      for (let at = text.indexOf("[["); at !== -1;) {
        const closing = text.indexOf("]]", at);
        if (closing === -1) break;
        nodes.push(
          { from: at, to: at + 2, classes: ["formatting-link-start"] },
          { from: at + 2, to: closing, classes: ["hmd-internal-link"] },
          {
            from: closing,
            to: closing + 2,
            classes: ["formatting-link-end"],
          },
        );
        at = text.indexOf("[[", closing);
      }
      for (const node of nodes) {
        enter({
          ...node,
          type: {
            prop: (property: unknown) =>
              property === tokenClassNodeProp
                ? node.classes.join(" ")
                : undefined,
          },
        });
      }
    },
  });
  const trees = new WeakMap<Text, ReturnType<typeof treeOf>>();
  return {
    ...actual,
    tokenClassNodeProp,
    syntaxTree: (state: EditorState) => {
      const prior = trees.get(state.doc);
      if (prior) return prior;
      const tree = treeOf(state);
      trees.set(state.doc, tree);
      return tree;
    },
  };
});

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("obsidian")>();
  const { StateField } = await import("@codemirror/state");
  return {
    ...actual,
    editorInfoField: StateField.define({
      create: () => ({
        file: { path: "note.md" },
        app: { workspace: { trigger: () => undefined } },
      }),
      update: (value: unknown) => value,
    }),
    editorLivePreviewField: StateField.define({
      create: () => editorMode.livePreview,
      update: (value) => value,
    }),
  };
});

import type { DocumentCitations } from "#obsidian/citation-text/present.ts";
import type { CitationHoverRequest } from "#obsidian/citekey-navigation/index.ts";
import { editorInfoField, editorLivePreviewField } from "obsidian";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { heldCitekeyOf } from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import { wikilinkEditorExtension } from "./extension.ts";

import { occurrences, rendered } from "#__fixtures__/citation-text.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { citationKey } from "#obsidian/citation-text/present.ts";
import { hoverPreferences } from "#obsidian/citekey-navigation/index.ts";

const LITERATURE_NOTE = {
  path: "literatures/example.md",
  indexedKey: "1/EXAMPLE",
  citationKey: "example",
};

const OTHER_NOTE = {
  path: "literatures/other.md",
  indexedKey: "1/OTHER",
  citationKey: "other",
};

function heldText(
  source: string,
  works: string[],
  { text, start = 0 }: { text: string; start?: number },
) {
  return [
    citationKey({ source, works }),
    occurrences(rendered(text), start),
  ] as const;
}

function harness(
  doc: string,
  overrides: Partial<Settings> = {},
  editor: Pick<EditorStateConfig, "extensions" | "selection"> = {},
) {
  const requests: CitationHoverRequest[] = [];
  const settings: Readonly<Settings> = { ...defaults, ...overrides };
  const hover = hoverPreferences(settings);
  const hold = (value: DocumentCitations): Held<DocumentCitations> => ({
    value,
    status: "fresh",
    settled: Promise.resolve(value),
  });
  let held = hold(citations());

  function citations(start = 0): DocumentCitations {
    return {
      bibliography: null,
      entrySerials: false,
      formatted: new Map([
        heldText("[@example, 7]", [LITERATURE_NOTE.indexedKey], {
          text: "(Example 2020, p. 7)",
          start,
        }),
        heldText(
          "[@example, 7; @other]",
          [LITERATURE_NOTE.indexedKey, OTHER_NOTE.indexedKey],
          { text: "(Example 2020, p. 7; Other 2021)", start },
        ),
      ]),
      summaries: new Map(),
      lookup: lookupAnswer(
        {},
        Object.fromEntries(
          [LITERATURE_NOTE, OTHER_NOTE].map((note) => [
            note.indexedKey,
            note.citationKey,
          ]),
        ),
      ),
      literalWorks: new Map(),
    };
  }

  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: editor.selection,
      extensions: [
        editorInfoField,
        editorLivePreviewField,
        editor.extensions ?? [],
        wikilinkEditorExtension({
          literatureNote: (linkpath, _sourcePath, lookup) => {
            const note =
              linkpath === "literatures/example"
                ? LITERATURE_NOTE
                : linkpath === "literatures/other"
                  ? OTHER_NOTE
                  : null;
            return note
              ? {
                  ...note,
                  citationKey: heldCitekeyOf(lookup, note.indexedKey) ?? null,
                }
              : null;
          },
          enabled: () => true,
          citationText: () => held,
          open: () => undefined,
          showPopover: Option.some((request) => requests.push(request)),
          hoverPreferences: () => hover,
          popoverHover: () => hover.action === "popover",
          clickIntercepted: () => !settings["citation.open-as-links"],
        }),
      ],
    }),
  });
  return {
    view,
    requests,
    selection: () => view.state.selection.main,
    citation: () => view.dom.querySelector<HTMLElement>(".zt-citation"),
    redraw: () => {
      held = hold(citations(7));
      view.dispatch({ changes: { from: 0, insert: "Before " } });
    },
    [Symbol.dispose]: () => view.destroy(),
  };
}

describe("wikilinkEditorExtension reveal in a freshly opened note", () => {
  const link = "[[literatures/example#cite:locator=7]]";

  it("keeps the first Citation formatted until a transaction sets the selection", () => {
    using editor = harness(link, {}, { selection: { anchor: 0 } });
    const { view } = editor;
    view.focus();
    expect(view.hasFocus).toBe(true);
    expect(editor.selection().anchor).toBe(0);
    view.dispatch({});

    expect(view.dom.querySelector(`.${themeHook.citation}`)).not.toBeNull();

    view.dispatch({ selection: { anchor: 0 } });

    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBeNull();
    expect(view.state.doc.toString()).toBe(link);
  });
});

describe("wikilinkEditorExtension search reveal", () => {
  it("reveals source while search highlights an unfocused Citation and restores its display when cleared", () => {
    const link = "[[literatures/example#cite:locator=7]]";
    const doc = `${link} after`;
    const match = Decoration.set(
      Decoration.mark({ class: "obsidian-search-match-highlight" }).range(
        2,
        13,
      ),
    );
    const setHighlights = StateEffect.define<DecorationSet>();
    const highlights = StateField.define({
      create: () => match,
      update: (value, transaction) => {
        for (const effect of transaction.effects) {
          if (effect.is(setHighlights)) return effect.value;
        }
        return value;
      },
      provide: (field) => EditorView.decorations.from(field),
    });
    using editor = harness(
      doc,
      {},
      {
        extensions: highlights,
        selection: { anchor: doc.length },
      },
    );
    const { view } = editor;
    const widget = () => view.dom.querySelector(`.${themeHook.citation}`);

    expect(view.hasFocus).toBe(false);
    expect(widget()).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);

    view.dispatch({ effects: setHighlights.of(Decoration.none) });
    expect(widget()).not.toBeNull();

    view.dispatch({ effects: setHighlights.of(match) });
    expect(widget()).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);

    const flash = Decoration.set(
      Decoration.mark({ class: "is-flashing" }).range(2, 13),
    );
    view.dispatch({ effects: setHighlights.of(flash) });
    expect(widget()).not.toBeNull();
  });
});

describe("wikilinkEditorExtension citation widget", () => {
  const link = "[[literatures/example#cite:locator=7]]";

  it("keeps the drawn Citation when its occurrence moves, and hands on the new place", () => {
    using editor = harness(link);
    const drawn = editor.citation()!;

    editor.redraw();
    expect(editor.citation()).toBe(drawn);
    drawn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    expect(editor.requests[0]?.shown?.at).toEqual({ kind: "offset", start: 7 });
  });

  it.each([
    [false, "edit"],
    [true, "open"],
  ])("marks what a click does while open as links is %s", (links, click) => {
    using editor = harness(link, { "citation.open-as-links": links });

    expect(editor.citation()?.dataset.ztClick).toBe(click);
  });
});
