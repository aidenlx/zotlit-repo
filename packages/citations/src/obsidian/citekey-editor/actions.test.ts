// @vitest-environment happy-dom
import type { NavigationPane } from "#obsidian/citekey-navigation/index.ts";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Effect } from "effect";
import type { Editor } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockPlugin } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { lookupAnswerFor } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import { addCitekeyEditorActions } from "./actions.ts";
import { citationRanges } from "./decorate.ts";
import { citationGroups, citekeyEditorExtension } from "./extension.ts";

import { lookupObservation } from "#__fixtures__/citation-index/citation-lookup.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { hoverPreferences } from "#obsidian/citekey-navigation/index.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

const ALL_COMMAND_IDS = [
  "open-citekey",
  "open-citekey-new-tab",
  "open-citekey-right",
  "open-citekey-window",
];

function editorAt(doc: string, head: number): Editor {
  return stubService<Editor>("Editor", {
    cm: stubService<Editor["cm"]>("EditorView", {
      state: EditorState.create({
        doc,
        extensions: citationGroups.init(() =>
          citationRanges(doc, scanNote(doc).citations),
        ),
        selection: { anchor: head },
      }),
    }),
  });
}

const bridges: AsyncDisposable[] = [];
afterEach(async () => {
  for (const bridge of bridges.splice(0)) await bridge[Symbol.asyncDispose]();
});

function setup(
  enabled: boolean,
  open: Effect.Effect<void> = Effect.void,
): {
  plugin: ReturnType<typeof createMockPlugin>;
  opened: [citekey: string, pane: NavigationPane][];
  run: (id: string, editor: Editor, checking: boolean) => boolean;
  unload: () => Promise<void>;
} {
  const opened: [string, NavigationPane][] = [];
  const plugin = createMockPlugin();
  const bridge = openTestBridge();
  bridges.push(bridge);
  addCitekeyEditorActions(plugin, {
    citekeyEditor: {
      navigationEnabled: Effect.succeed(enabled),
      openCitekey: vi.fn((citekey: string, pane: NavigationPane) =>
        Effect.sync(() => {
          opened.push([citekey, pane]);
        }).pipe(Effect.andThen(open)),
      ),
    },
    bridge,
  });
  return {
    plugin,
    opened,
    unload: async () => {
      await bridge[Symbol.asyncDispose]();
    },
    run: (id, editor, checking) =>
      plugin.commands
        .get(id)
        ?.editorCheckCallback?.(checking, editor, null as never) === true,
  };
}

describe("addCitekeyEditorActions", () => {
  it("opens the citekey under the cursor in the command's own pane", () => {
    const { opened, run } = setup(true);
    const editor = editorAt("See @doe2024 here.", 8);

    expect(run("open-citekey", editor, true)).toBe(true);
    expect(opened).toEqual([]);

    for (const id of ALL_COMMAND_IDS) {
      expect(run(id, editor, false)).toBe(true);
    }
    expect(opened).toEqual([
      ["doe2024", false],
      ["doe2024", "tab"],
      ["doe2024", "split"],
      ["doe2024", "window"],
    ]);
  });

  it("opens the citekey once the scan answers when it runs before it", async () => {
    const doc = "See @doe2024 here.\nNo key.";
    const scan =
      Promise.withResolvers<ReturnType<typeof scanNote>["citations"]>();
    using view = Object.assign(
      new EditorView({
        doc,
        selection: { anchor: 8 },
        extensions: citekeyEditorExtension({
          parse: () => scan.promise,
          open: () => undefined,
          showPopover: () => undefined,
          hoverPreferences: () => hoverPreferences(defaults),
          hoverNotePath: () => null,
          workspace: { trigger: () => {} },
          observeLookup: (changed) =>
            lookupObservation(
              ({ citekeys = [] }) => lookupAnswerFor(citekeys, {}, "test"),
              changed,
            ),
          navigationEnabled: () => true,
          showFormatted: () => false,
          citationText: () => null,
        }),
      }),
      { [Symbol.dispose]: () => view.destroy() },
    );
    const editor = stubService<Editor>("Editor", { cm: view });
    const done = Promise.withResolvers<void>();
    const { opened, run } = setup(
      true,
      Effect.sync(() => done.resolve()),
    );

    expect(run("open-citekey", editor, true)).toBe(true);
    expect(run("open-citekey", editor, false)).toBe(true);
    expect(opened).toEqual([]);
    view.dispatch({ selection: { anchor: doc.length } });
    expect(run("open-citekey", editor, true)).toBe(false);
    view.dispatch({ selection: { anchor: 8 } });

    scan.resolve(scanNote(doc).citations);
    await done.promise;
    expect(opened).toEqual([["doe2024", false]]);
  });
});
