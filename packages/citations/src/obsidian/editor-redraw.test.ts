// @vitest-environment happy-dom
import type { CitationTextEvent } from "#obsidian/citation-text/service.ts";
import type { Extension } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { App, MarkdownFileInfo } from "obsidian";
import { TFile, editorInfoField, editorLivePreviewField } from "obsidian";
import { vi } from "vitest";

import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { NoteIndexChange } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { lookupForWorks } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { AnnotationPopover } from "./annotation-popover/service.ts";
import { CitationLookup } from "./citation-index/lookup-service.ts";
import { CitationIndex } from "./citation-index/service.ts";
import { CitationParse } from "./citation-parse/service.ts";
import { CitationPopover } from "./citation-popover/service.ts";
import { CitationText } from "./citation-text/service.ts";
import { pendingScans } from "./citekey-editor/extension.ts";
import { layerCitekeyEditorExtension } from "./citekey-editor/register.ts";
import { CitekeyEditor } from "./citekey-editor/service.ts";
import { wikilinkDecorationsChanged } from "./wikilink-editor/extension.ts";
import { layerWikilinkEditor } from "./wikilink-editor/service.ts";

import { occurrences, rendered } from "#__fixtures__/citation-text.ts";
import { recordInlineRenders } from "#__fixtures__/citation-text/rendering.ts";
import { completeSyntaxTree } from "#__fixtures__/html-widget.ts";
import { settingsFeed } from "#__fixtures__/settings.ts";
import { inProcessParseClient } from "#core/citation-parse/in-process.ts";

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
      create: () => null,
      update: (value) => value,
    }),
    editorLivePreviewField: StateField.define({
      create: () => true,
      update: (value) => value,
    }),
  };
});

const CITATION = "[@doe2024]";

const openEditors = Effect.fnUntraced(function* () {
  const registered: Extension[] = [];
  const host = testPluginHost({
    registerEditorExtension: (extension) => {
      registered.push(extension);
    },
    registerHoverLinkSource: () => undefined,
  });
  const text = testEvent<CitationTextEvent>();
  const notes = testEvent<NoteIndexChange>();
  let formatted = "Doe (2024)";
  yield* Layer.build(
    Layer.mergeAll(layerCitekeyEditorExtension, layerWikilinkEditor).pipe(
      Layer.provide(
        Layer.mergeAll(
          host.layer,
          layerWorkspaceFrom(new MemoryWorkspace()),
          settingsFeed().layer,
          Layer.mock(MetadataCache, {}),
          Layer.mock(NoteIndex, { changes: notes.stream }),
          Layer.mock(CitationParse, inProcessParseClient),
          Layer.mock(CitationIndex, {
            getCitationDocument: () =>
              Effect.fail(DbUnavailable.make({ message: "Index closed" })),
          }),
          Layer.mock(CitekeyEditor, {}),
          Layer.mock(CitationText, {
            events: text.stream,
            peek: () =>
              Effect.sync(() => {
                const value = {
                  formatted: new Map([
                    [CITATION, occurrences(rendered(formatted))],
                  ]),
                  entrySerials: false,
                  summaries: new Map(),
                  lookup: lookupForWorks(new Map([["doe2024", "DOE22345"]])),
                  literalWorks: new Map([["doe2024", "DOE22345"]]),
                };
                return {
                  value,
                  status: "fresh",
                  settled: Promise.resolve(value),
                } as const;
              }),
          }),
          Layer.mock(CitationLookup, {
            observe: () =>
              Effect.succeed({
                current: null,
                set: () => undefined,
                [Symbol.dispose]: () => undefined,
              }),
          }),
          Layer.mock(CitationPopover, {}),
          Layer.mock(AnnotationPopover, {}),
        ),
      ),
    ),
  );
  return {
    text,
    notes,
    format: (next: string) => {
      formatted = next;
    },
    mountEditor: (path: string, extension: Extension = []) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const view = new EditorView({
            parent: document.body,
            state: EditorState.create({
              doc: CITATION,
              extensions: [
                editorInfoField.init(() =>
                  stubService<MarkdownFileInfo>("MarkdownFileInfo", {
                    file: Object.assign(new TFile(), { path }),
                    app: stubService<App>("App", {}),
                  }),
                ),
                editorLivePreviewField,
                registered,
                extension,
              ],
            }),
          });
          completeSyntaxTree(view);
          return view;
        }),
        (view) => Effect.sync(() => view.destroy()),
      ).pipe(
        Effect.tap((view) =>
          Effect.promise(async () => pendingScans.get(view)),
        ),
      ),
  };
});

describe("a redraw in editors that no Markdown view lists, such as an open table cell", () => {
  it.effect("draws the new form of a citation key", () =>
    Effect.gen(function* () {
      const renders = yield* Effect.acquireDisposable(
        Effect.sync(recordInlineRenders),
      );
      const h = yield* openEditors();
      const cell = yield* h.mountEditor("note.md");
      const other = yield* h.mountEditor("other.md");
      const drawn = () => [cell, other].map(({ dom }) => renders.in(dom));
      const before = [rendered("Doe (2024)").content];
      const after = [rendered("[1]").content];
      expect(drawn()).toEqual([before, before]);

      h.format("[1]");
      h.text.emit({ type: "changed", path: "note.md" });
      expect(drawn()).toEqual([after, before]);

      h.text.emit({ type: "invalidated" });
      expect(drawn()).toEqual([after, after]);
    }),
  );

  it.effect("reaches wikilink citations when a Literature Note changes", () =>
    Effect.gen(function* () {
      const h = yield* openEditors();
      const redrawn: string[] = [];
      const recording = (name: string) =>
        EditorView.updateListener.of(({ transactions }) => {
          for (const { effects } of transactions)
            for (const effect of effects)
              if (effect.is(wikilinkDecorationsChanged)) redrawn.push(name);
        });
      yield* h.mountEditor("note.md", recording("note"));
      yield* h.mountEditor("note.md", recording("table cell"));

      h.notes.emit({
        type: "changed",
        file: Object.assign(new TFile(), { path: "Doe 2024.md" }),
      });

      expect(redrawn).toEqual(["note", "table cell"]);
    }),
  );
});
