import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Option } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  lookupAnswerFor,
  lookupForWorks,
} from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import { lookupObservation } from "#__fixtures__/citation-index/citation-lookup.ts";
// @vitest-environment happy-dom
import { scanNote } from "#worker/citation-index/scan-note.ts";

const { editorMode, parseState, tokenClassNodeProp, lineClassNodeProp } =
  vi.hoisted(() => ({
    editorMode: { livePreview: true },
    parseState: { behind: false, footnote: true },
    tokenClassNodeProp: {},
    lineClassNodeProp: {},
  }));

vi.mock("@codemirror/language", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@codemirror/language")>();
  return {
    ...actual,
    tokenClassNodeProp,
    lineClassNodeProp,
    syntaxTree: (state: EditorState) => ({
      length: parseState.behind ? 0 : state.doc.length,
      iterate: ({ enter }: { enter: (node: object) => void }) => {
        if (parseState.behind || !parseState.footnote) return;
        enter({
          from: 6,
          to: 16,
          type: {
            prop: (property: unknown) =>
              property === tokenClassNodeProp ? "footref" : undefined,
          },
        });
      },
    }),
  };
});

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("obsidian")>();
  const { StateField } = await import("@codemirror/state");
  return {
    ...actual,
    editorInfoField: StateField.define({
      create: () => ({ file: { path: "note.md" } }),
      update: (value) => value,
    }),
    editorLivePreviewField: StateField.define({
      create: () => editorMode.livePreview,
      update: (value) => value,
    }),
  };
});

import type { DocumentCitations } from "#obsidian/citation-text/present.ts";
import { editorInfoField, editorLivePreviewField } from "obsidian";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";

import { citekeyEditorExtension } from "./extension.ts";

import { rendered } from "#__fixtures__/citation-text.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { hoverPreferences } from "#obsidian/citekey-navigation/index.ts";

beforeEach(() => {
  parseState.behind = false;
  parseState.footnote = true;
});

afterEach(() => vi.restoreAllMocks());

it.each([
  {
    condition: "the parse is behind the viewport",
    prepare: (_view: EditorView) => {
      parseState.behind = true;
    },
  },
  {
    condition: "an IME composition is active",
    prepare: (view: EditorView) => {
      parseState.footnote = false;
      vi.spyOn(view, "composing", "get").mockReturnValue(true);
    },
  },
])(
  "keeps a citation's footnote treatment while $condition",
  async ({ prepare }) => {
    const doc = "[^1]: [@doe2024] tail\n\nsee[^1]";
    const citations: DocumentCitations = {
      formatted: new Map([
        [
          "[@doe2024]",
          [{ start: 6, text: rendered("Doe (2024)"), serials: [] }],
        ],
      ]),
      bibliography: null,
      entrySerials: false,
      summaries: new Map([["DOE22345", "Doe (2024)"]]),
      lookup: lookupForWorks(new Map([["doe2024", "DOE22345"]])),
      literalWorks: new Map([["doe2024", "DOE22345"]]),
    };
    const held: Held<DocumentCitations> = {
      value: citations,
      status: "fresh",
      settled: Promise.resolve(citations),
    };
    using view = Object.assign(
      new EditorView({
        parent: document.body,
        state: EditorState.create({
          doc,
          extensions: [
            editorInfoField,
            editorLivePreviewField,
            citekeyEditorExtension({
              parse: async (text) => scanNote(text).citations,
              open: () => undefined,
              showPopover: Option.none(),
              hoverPreferences: () => hoverPreferences(defaults),
              hoverNotePath: () => null,
              workspace: { trigger: () => {} },
              observeLookup: (changed) =>
                lookupObservation(
                  ({ citekeys = [] }) => lookupAnswerFor(citekeys, {}, "test"),
                  changed,
                ),
              navigationEnabled: () => true,
              showFormatted: () => true,
              citationText: () => held,
            }),
          ],
        }),
      }),
      { [Symbol.dispose]: () => view.destroy() },
    );
    await Promise.resolve();
    const drawn = view.dom.querySelector(`.${themeHook.citation}`);
    expect(drawn?.matches(".cm-footref")).toBe(true);

    prepare(view);
    view.dispatch({
      changes: { from: 0, insert: "x" },
    });

    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBe(drawn);
    expect(drawn?.matches(".cm-footref")).toBe(true);
  },
);
