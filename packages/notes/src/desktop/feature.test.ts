// @vitest-environment happy-dom
import { Events } from "obsidian";
import { expect, it } from "vitest";

import type { FeatureContext } from "@zotlit/plugin-shell/obsidian/feature.ts";

import { notes } from "./feature.ts";

it("registers Insert citation and the Citation Suggester once on desktop", () => {
  const commands: string[] = [];
  const editorSuggests: unknown[] = [];
  const app = { workspace: new Events(), vault: {} };
  const recorders: Record<string | symbol, unknown> = {
    app,
    addCommand: (command: { id: string }) => {
      commands.push(command.id);
      return command;
    },
    registerEditorSuggest: (suggest: unknown) => {
      editorSuggests.push(suggest);
    },
  };
  const plugin = new Proxy(recorders, {
    get: (target, key) => target[key] ?? (() => {}),
  });
  const context: object = {
    plugin,
    app,
    bridge: {},
    read: () => ({}),
  };

  notes.onload(context as FeatureContext);

  expect(commands.filter((id) => id === "insert-citation")).toHaveLength(1);
  expect(editorSuggests).toHaveLength(1);
});
