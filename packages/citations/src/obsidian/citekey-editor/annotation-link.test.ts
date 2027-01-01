// @vitest-environment happy-dom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Option } from "effect";
import { describe, expect, it, vi } from "vitest";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";

import { recordInlineRenders } from "#__fixtures__/citation-text/rendering.ts";

const { editorMode } = vi.hoisted(() => ({
  editorMode: { livePreview: false },
}));

vi.mock("@codemirror/language", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@codemirror/language")>()),
  ...(await import("#__fixtures__/citekey-editor/hypermd-tree.ts")),
}));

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

import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import type { AnnotationLinkHoverHandlers } from "./annotation-link.ts";
import { annotationLinkHoverExtension } from "./annotation-link.ts";

import { presented } from "#__fixtures__/citation-text.ts";

function linkHandlers(
  overrides: Partial<AnnotationLinkHoverHandlers> = {},
): AnnotationLinkHoverHandlers {
  return {
    showAnnotation: Option.none(),
    showCitations: () => false,
    citationText: () => {
      throw new Error("No citation text is read while citations are off");
    },
    openItem: () => {
      throw new Error("Nothing opens a Literature Note here");
    },
    ...overrides,
  };
}

const CITATION_URL =
  "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=2";
const CITATION = `[](${CITATION_URL})`;
const CITATION_START = 4;

function citationsOf(
  formatted: Record<string, number[]> = { [CITATION]: [CITATION_START] },
): Held<DocumentCitations> {
  const value: DocumentCitations = {
    lookup: lookupAnswer({}, { ABCD2345: "doe2024" }),
    formatted: new Map(
      Object.entries(formatted).map(([source, starts]) => [
        source,
        starts.map((start) => ({
          ...presented("(Doe 2024, 2)"),
          text: {
            ...presented("(Doe 2024, 2)").text,
            citations: [{ id: "ABCD2345", mode: "normal" as const }],
          },
          start,
        })),
      ]),
    ),
    bibliography: null,
    entrySerials: false,
    summaries: new Map(),
    literalWorks: new Map(),
  };
  return { value, status: "fresh", settled: Promise.resolve(value) };
}

function livePreviewEditor(
  doc: string,
  handlers: AnnotationLinkHoverHandlers,
  { livePreview = true }: { livePreview?: boolean } = {},
): EditorView {
  editorMode.livePreview = livePreview;
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      extensions: [
        editorInfoField,
        editorLivePreviewField,
        annotationLinkHoverExtension(handlers),
      ],
    }),
  });
  if (livePreview) view.dom.classList.add("is-live-preview");
  return view;
}

describe("Annotation Citations in Live Preview", () => {
  it("shows the formatted citation in place of the link", () => {
    using renders = recordInlineRenders();
    const view = livePreviewEditor(
      `See ${CITATION} here.`,
      linkHandlers({
        showCitations: () => true,
        citationText: () => citationsOf(),
      }),
    );
    using _ = { [Symbol.dispose]: () => view.destroy() };

    expect(renders.in(view.dom)).toEqual([[{ t: "Str", c: "(Doe 2024, 2)" }]]);
  });

  it("keeps the link while Annotation Citations are off", () => {
    const view = livePreviewEditor(
      `See ${CITATION} here.`,
      linkHandlers({ citationText: () => citationsOf() }),
    );
    using _ = { [Symbol.dispose]: () => view.destroy() };

    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBeNull();
  });

  it("keeps a link with text, and one the citations leave out, as links", () => {
    const labelled = `[p. 2](${CITATION_URL})`;
    const view = livePreviewEditor(
      `See ${labelled} and ${CITATION} here.`,
      linkHandlers({
        showCitations: () => true,
        citationText: () => citationsOf({ [labelled]: [4] }),
      }),
    );
    using _ = { [Symbol.dispose]: () => view.destroy() };

    expect(view.dom.querySelector(`.${themeHook.citation}`)).toBeNull();
    expect(view.state.doc.toString()).toBe(
      `See ${labelled} and ${CITATION} here.`,
    );
  });
});
