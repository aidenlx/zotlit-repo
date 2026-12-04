import type { App, Command, Editor, EditorPosition, Plugin } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { resolveCitationTrigger } from "./editor-suggest.ts";
import type { CitationSuggestDeps } from "./register.ts";
import { registerCitationSuggest } from "./register.ts";

function lineEditor(text: string, from: number, to = from) {
  const state = { text, from, to, origins: [] as (string | undefined)[] };
  const editor = stubService<Editor>("Editor", {
    replaceSelection: (insert: string, origin?: string) => {
      state.origins.push(origin);
      state.text =
        state.text.slice(0, state.from) + insert + state.text.slice(state.to);
      state.from = state.to = state.from + insert.length;
    },
    getCursor: () => ({ line: 0, ch: state.to }),
    setCursor: (pos: EditorPosition | number) => {
      if (typeof pos === "number") throw new Error("unexpected line cursor");
      state.from = state.to = pos.ch;
    },
  });
  return { editor, state };
}

function startCitationCommand(): Command {
  const commands: Command[] = [];
  registerCitationSuggest(
    stubService<Pick<Plugin, "registerEditorSuggest" | "addCommand">>(
      "Plugin",
      {
        registerEditorSuggest: vi.fn(),
        addCommand: (command: Command) => {
          commands.push(command);
          return command;
        },
      },
    ),
    stubService<CitationSuggestDeps>("CitationSuggestDeps", {
      app: stubService<App>("App", {}),
    }),
  );
  return commands.find((command) => command.id === "start-citation")!;
}

describe("Start citation command", () => {
  it.each([
    { label: "an empty selection", text: "see ", from: 4, to: 4 },
    { label: "a selection", text: "see here", from: 4, to: 8 },
  ])(
    "inserts [@] over $label with the cursor before ]",
    ({ text, from, to }) => {
      const line = "see [@]";
      const { editor, state } = lineEditor(text, from, to);
      void startCitationCommand().editorCallback!(
        editor,
        stubService("MarkdownView", {}),
      );
      expect(state.text).toBe(line);
      expect(state.from).toBe(line.length - 1);
      expect(state.to).toBe(line.length - 1);
      expect(state.origins).toEqual(["input.type"]);
    },
  );

  it("leaves a Bracket Trigger whose range takes the closing bracket", () => {
    const line = "see [@]";
    for (const atTrigger of [false, true]) {
      expect(
        resolveCitationTrigger(line, line.length - 1, { atTrigger }),
      ).toEqual({ start: 4, end: line.length, query: "", variant: "main" });
    }
  });
});
