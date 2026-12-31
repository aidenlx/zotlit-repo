// @vitest-environment happy-dom
import type { CitationLookupState } from "#obsidian/citation-index/lookup-service.ts";
import type { CitationTextEvent } from "#obsidian/citation-text/service.ts";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { it } from "@effect/vitest";
import { Effect, Exit, Layer, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { HoverLinkSource } from "obsidian";
import { describe, expect } from "vitest";

import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { lookupAnswerFor } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import { layerCitekeyEditorExtension } from "./register.ts";
import { CitekeyEditor } from "./service.ts";

import { lookupObservation } from "#__fixtures__/citation-index/citation-lookup.ts";
import { settingsFeed } from "#__fixtures__/settings.ts";
import { AnnotationPopover } from "#obsidian/annotation-popover/service.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";
import { CitationParse } from "#obsidian/citation-parse/service.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";

const openExtension = Effect.fnUntraced(function* (
  overrides: Partial<Settings> = {},
) {
  const settings = settingsFeed(overrides);
  const extensions: unknown[][] = [];
  const sources: Record<string, HoverLinkSource> = {};
  const host = testPluginHost({
    registerEditorExtension: (extension) => {
      if (Array.isArray(extension)) extensions.push(extension);
    },
    registerHoverLinkSource: (id, info) => {
      sources[id] = info;
    },
  });
  const workspace = new MemoryWorkspace();
  workspace.openMarkdownEditor("note.md");
  workspace.openMarkdownEditor("other.md");
  const text = testEvent<CitationTextEvent>();
  const lookup = testEvent<CitationLookupState>();
  const scopeResult = yield* Scope.Scope;
  const scope = yield* Scope.fork(scopeResult);
  yield* Layer.buildWithScope(
    layerCitekeyEditorExtension.pipe(
      Layer.provide(
        Layer.mergeAll(
          host.layer,
          Layer.mock(CitationParse, { parse: () => Effect.never }),
          Layer.mock(CitationIndex, {}),
          layerWorkspaceFrom(workspace),
          settings.layer,
          Layer.mock(CitekeyEditor, {}),
          Layer.mock(CitationText, { events: text.stream }),
          Layer.mock(CitationLookup, {
            observe: (changed) =>
              Effect.sync(() =>
                lookupObservation(
                  ({ citekeys = [] }) => lookupAnswerFor(citekeys, {}, "test"),
                  changed,
                ),
              ),
            changes: lookup.stream,
            invalidated: lookup.stream.pipe(Stream.map(() => undefined)),
          }),
          Layer.mock(CitationPopover, {}),
          Layer.mock(AnnotationPopover, {}),
        ),
      ),
    ),
    scope,
  );
  return {
    settings,
    registered: () => extensions.at(-1)!,
    sources,
    workspace,
    text,
    lookup,
    unload: Scope.close(scope, Exit.void),
  };
});

describe("CitekeyEditor extension settings lifecycle", () => {
  it.effect(
    "registers the extension while formatting or navigation is enabled",
    () =>
      Effect.gen(function* () {
        const h = yield* openExtension({
          "citation.show-formatted": false,
          "citation.open-as-links": false,
        });
        expect(h.registered()).toEqual([]);

        h.settings.update({ "citation.show-formatted": true });
        expect(h.registered()).toHaveLength(1);

        h.settings.update({ "citation.open-as-links": true });
        expect(h.registered()).toHaveLength(1);
        expect(h.workspace.reconfigures).toBe(1);

        h.settings.update({ "citation.show-formatted": false });
        expect(h.registered()).toHaveLength(1);

        h.settings.update({ "citation.open-as-links": false });
        expect(h.registered()).toEqual([]);

        h.settings.update({ "citation.show-formatted": true });
        yield* h.unload;
        expect(h.registered()).toEqual([]);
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
        expect(h.registered()).toEqual([]);

        h.settings.update({ "citation.pandoc-citations": true });
        expect(h.registered()).toHaveLength(1);

        h.settings.update({ "citation.pandoc-citations": false });
        expect(h.registered()).toEqual([]);
      }),
  );

  it.effect(
    "leaves no unhandled rejection when the plugin unloads during a scan",
    () =>
      Effect.gen(function* () {
        const rejections: unknown[] = [];
        const record = (reason: unknown) => rejections.push(reason);
        yield* Effect.acquireRelease(
          Effect.sync(() => process.on("unhandledRejection", record)),
          () => Effect.sync(() => process.off("unhandledRejection", record)),
        );
        const h = yield* openExtension();
        yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new EditorView({
                doc: "[@doe2024]",
                extensions: h.registered() as Extension[],
              }),
          ),
          (view) => Effect.sync(() => view.destroy()),
        );

        yield* h.unload;
        yield* TestClock.withLive(Effect.sleep("1 millis"));
        expect(rejections).toEqual([]);
      }),
  );
});
