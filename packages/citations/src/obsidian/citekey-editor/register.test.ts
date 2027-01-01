import type { CitationLookupState } from "#obsidian/citation-index/lookup-service.ts";
import type { CitationTextEvent } from "#obsidian/citation-text/service.ts";
import type { Extension } from "@codemirror/state";
import { it } from "@effect/vitest";
import { Effect, Exit, Layer, Option, Scope, Stream } from "effect";
import type { HoverLinkSource } from "obsidian";
import { describe, expect, vi } from "vitest";

import type { NestedEditor } from "@zotlit/obsidian-kit/__fixtures__/nested-editor.ts";
import { openNestedEditor } from "@zotlit/obsidian-kit/__fixtures__/nested-editor.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";

import { citationGroups, citekeyDecorationsChanged } from "./extension.ts";
import { layerCitekeyEditorExtension } from "./register.ts";
import { CitekeyEditor } from "./service.ts";

import { settingsFeed } from "#__fixtures__/settings.ts";
import { AnnotationPopover } from "#obsidian/annotation-popover/service.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";
import { CitationParse } from "#obsidian/citation-parse/service.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("obsidian")>();
  const { StateField } = await import("@codemirror/state");
  return {
    ...actual,
    editorInfoField: StateField.define({
      create: () => null,
      update: (value) => value,
    }),
  };
});

const openExtension = Effect.fnUntraced(function* (
  overrides: Partial<Settings> = {},
) {
  const settings = settingsFeed(overrides);
  const registered: Extension[] = [];
  const sources: Record<string, HoverLinkSource> = {};
  const host = testPluginHost({
    registerEditorExtension: (extension) => {
      registered.push(extension);
    },
    registerHoverLinkSource: (id, info) => {
      sources[id] = info;
    },
  });
  const workspace = new MemoryWorkspace();
  const text = testEvent<CitationTextEvent>();
  const lookup = testEvent<CitationLookupState>();
  const scopeResult = yield* Scope.Scope;
  const scope = yield* Scope.fork(scopeResult);
  yield* Layer.buildWithScope(
    layerCitekeyEditorExtension.pipe(
      Layer.provide(
        Layer.mergeAll(
          host.layer,
          Layer.mock(CitationParse, {}),
          Layer.mock(CitationIndex, {}),
          layerWorkspaceFrom(workspace),
          settings.layer,
          Layer.mock(CitekeyEditor, {}),
          Layer.mock(CitationText, { events: text.stream }),
          Layer.mock(CitationLookup, {
            changes: lookup.stream,
            invalidated: lookup.stream.pipe(Stream.map(() => undefined)),
          }),
          Layer.succeed(CitationPopover, Option.none()),
          Layer.succeed(AnnotationPopover, Option.none()),
        ),
      ),
    ),
    scope,
  );
  return {
    settings,
    openEditor: (path = "note.md") => openNestedEditor(registered, path),
    sources,
    workspace,
    text,
    lookup,
    unload: Scope.close(scope, Exit.void),
  };
});

const loadsCitekeys = ({ state }: NestedEditor) =>
  state.field(citationGroups, false) !== undefined;

describe("CitekeyEditor extension settings lifecycle", () => {
  it.effect(
    "loads the extension while formatting or navigation is enabled",
    () =>
      Effect.gen(function* () {
        const h = yield* openExtension({
          "citation.show-formatted": false,
          "citation.open-as-links": false,
        });
        const loaded = () => loadsCitekeys(h.openEditor());
        expect(loaded()).toBe(false);

        h.settings.update({ "citation.show-formatted": true });
        expect(loaded()).toBe(true);

        h.settings.update({ "citation.open-as-links": true });
        h.settings.update({ "citation.show-formatted": false });
        expect(loaded()).toBe(true);

        h.settings.update({ "citation.open-as-links": false });
        expect(loaded()).toBe(false);

        h.settings.update({ "citation.show-formatted": true });
        yield* h.unload;
        expect(loaded()).toBe(false);
      }),
  );

  it.effect("leaves an open table cell when formatting goes off", () =>
    Effect.gen(function* () {
      const h = yield* openExtension();
      const cell = h.openEditor();
      expect(loadsCitekeys(cell)).toBe(true);

      h.settings.update({ "citation.show-formatted": false });
      expect(loadsCitekeys(cell)).toBe(false);

      h.settings.update({ "citation.show-formatted": true });
      expect(loadsCitekeys(cell)).toBe(true);
    }),
  );

  it.effect(
    "stays off while Pandoc citations are off, whatever the editor toggle says",
    () =>
      Effect.gen(function* () {
        const h = yield* openExtension({
          "citation.pandoc-citations": false,
          "citation.open-as-links": true,
        });
        const loaded = () => loadsCitekeys(h.openEditor());
        expect(loaded()).toBe(false);

        h.settings.update({ "citation.pandoc-citations": true });
        expect(loaded()).toBe(true);

        h.settings.update({ "citation.pandoc-citations": false });
        expect(loaded()).toBe(false);
      }),
  );
});

describe("CitekeyEditor redraw", () => {
  it.effect("reaches an open table cell, which no Markdown view lists", () =>
    Effect.gen(function* () {
      const h = yield* openExtension();
      const cell = h.openEditor("note.md");
      const other = h.openEditor("other.md");
      const redraws = () =>
        [cell, other].map(
          ({ effects }) =>
            effects.filter((effect) => effect.is(citekeyDecorationsChanged))
              .length,
        );

      h.text.emit({ type: "changed", path: "note.md" });
      expect(redraws()).toEqual([1, 0]);

      h.text.emit({ type: "invalidated" });
      expect(redraws()).toEqual([2, 1]);
    }),
  );

  it.effect(
    "clears the citation of an annotation link when formatting goes off",
    () =>
      Effect.gen(function* () {
        const h = yield* openExtension({
          "citation.annotation-citations": true,
          "citation.render-annotation-citations": true,
        });
        const note = h.openEditor();

        h.settings.update({ "citation.show-formatted": false });
        expect(
          note.effects.some((effect) => effect.is(citekeyDecorationsChanged)),
        ).toBe(true);
      }),
  );
});
