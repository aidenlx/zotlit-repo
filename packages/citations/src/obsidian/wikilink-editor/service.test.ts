import type { CitationLookupState } from "#obsidian/citation-index/lookup-service.ts";
import type { CitationTextEvent } from "#obsidian/citation-text/service.ts";
import type { Extension } from "@codemirror/state";
import { it } from "@effect/vitest";
import { Effect, Exit, Layer, Option, Scope, Stream } from "effect";
import { TFile } from "obsidian";
import { describe, expect, vi } from "vitest";

import { openNestedEditor } from "@zotlit/obsidian-kit/__fixtures__/nested-editor.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { NoteIndexChange } from "@zotlit/plugin-services/obsidian/note-index/service.ts";

import { wikilinkDecorationsChanged } from "./extension.ts";
import { layerWikilinkEditor } from "./service.ts";

import { settingsFeed } from "#__fixtures__/settings.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";
import { CitekeyEditor } from "#obsidian/citekey-editor/service.ts";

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

const openEditor = Effect.fnUntraced(function* (
  overrides: Partial<Settings> = {},
) {
  const settings = settingsFeed(overrides);
  const extensions: unknown[][] = [];
  const registered: Extension[] = [];
  const host = testPluginHost({
    registerEditorExtension: (extension) => {
      registered.push(extension);
      if (Array.isArray(extension)) extensions.push(extension);
    },
  });
  const workspace = new MemoryWorkspace();
  const notes = testEvent<NoteIndexChange>();
  const text = testEvent<CitationTextEvent>();
  const lookup = testEvent<CitationLookupState>();
  const scopeResult = yield* Scope.Scope;
  const scope = yield* Scope.fork(scopeResult);
  yield* Layer.buildWithScope(
    layerWikilinkEditor.pipe(
      Layer.provide(
        Layer.mergeAll(
          host.layer,
          layerWorkspaceFrom(workspace),
          settings.layer,
          Layer.mock(MetadataCache, {}),
          Layer.mock(NoteIndex, { changes: notes.stream }),
          Layer.mock(CitekeyEditor, {}),
          Layer.mock(CitationText, { events: text.stream }),
          Layer.mock(CitationLookup, {
            changes: lookup.stream,
            invalidated: lookup.stream.pipe(Stream.map(() => undefined)),
          }),
          Layer.succeed(CitationPopover, Option.none()),
        ),
      ),
    ),
    scope,
  );
  return {
    settings,
    registered: () => extensions.at(-1)!,
    openCell: () => openNestedEditor(registered, "note.md"),
    workspace,
    notes,
    text,
    lookup,
    unload: Scope.close(scope, Exit.void),
  };
});

describe("WikilinkEditor registration", () => {
  it.effect(
    "installs the extension once so source settings can change live",
    () =>
      Effect.gen(function* () {
        const h = yield* openEditor({
          "citation.wikilink-citations": false,
          "citation.show-formatted": false,
        });

        expect(h.registered()).toHaveLength(1);
        expect(h.workspace.reconfigures).toBe(1);

        yield* h.unload;
        expect(h.registered()).toEqual([]);
        expect(h.workspace.reconfigures).toBe(2);
      }),
  );
});

describe("WikilinkEditor redraw", () => {
  it.effect("reaches an open table cell when a Literature Note changes", () =>
    Effect.gen(function* () {
      const h = yield* openEditor();
      const cell = h.openCell();

      h.notes.emit({
        type: "changed",
        file: Object.assign(new TFile(), { path: "Doe 2024.md" }),
      });

      expect(
        cell.effects.map((effect) => effect.is(wikilinkDecorationsChanged)),
      ).toEqual([true]);
    }),
  );
});
