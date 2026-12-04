import { history, undo } from "@codemirror/commands";
import type { TransactionSpec } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  formatPlainTemplateDocument,
  parsePlainTemplateDocument,
} from "@zotlit/templates/facade";

import { extractSelection, partialCall } from "./extract-partial.ts";

const selected = "{{ zt.authors }}\n{{ zt.publicationTitle }}\n{{ zt.date }}";
function editor(source: string, head = source.length) {
  let state = EditorState.create({
    doc: source,
    selection: { anchor: 0, head },
    extensions: [history()],
  });
  return {
    get state() {
      return state;
    },
    dispatch(input: TransactionSpec) {
      state = state.update(input).state;
    },
    undo() {
      return undo({
        state,
        dispatch: (tr) => {
          state = tr.state;
        },
      });
    },
  };
}
it.effect.each(["liquid", "eta"] as const)(
  "replaces precisely the selected lines with a %s partial call",
  (language) =>
    Effect.gen(function* () {
      const view = editor(`${selected} kept`, selected.length);
      const answer = yield* extractSelection(view, (source) => {
        expect(source).toBe(selected);
        return Effect.succeed(partialCall("authors", language));
      });
      expect(answer).toBe("extracted");
      const call =
        language === "eta"
          ? '<%~ include("authors", zt) %>'
          : '{% render "authors" with zt as zt %}';
      expect(view.state.doc.toString()).toBe(`${call} kept`);
      expect(view.state.selection.main.anchor).toBe(call.length);
    }),
);
it.effect("keeps the selection when the prompt is dismissed", () =>
  Effect.gen(function* () {
    const view = editor(selected);
    const selection = yield* extractSelection(view, () => Effect.succeed(null));
    expect(selection).toBe("dismissed");
    expect(view.state.doc.toString()).toBe(selected);
    expect(view.state.selection.main).toMatchObject({
      anchor: 0,
      head: selected.length,
    });
  }),
);
it.effect(
  "preserves a horizontal rule at the start of the extracted partial",
  () =>
    Effect.gen(function* () {
      const source = `---\n${selected}`;
      const view = editor(source);
      yield* extractSelection(view, (body) => {
        expect(body).toBe(source);
        expect(
          parsePlainTemplateDocument(
            formatPlainTemplateDocument(body, "liquid"),
          ).source,
        ).toBe(source);
        return Effect.succeed(partialCall("authors", "liquid"));
      });
    }),
);
it.effect("keeps an edit made while the prompt was open", () =>
  Effect.gen(function* () {
    const view = editor(selected);
    const selection = yield* extractSelection(view, () =>
      Effect.sync(() => {
        view.dispatch({
          changes: { from: selected.length, insert: " changed" },
        });
        return partialCall("authors", "liquid");
      }),
    );
    expect(selection).toBe("stale");
    expect(view.state.doc.toString()).toBe(`${selected} changed`);
  }),
);
it.effect(
  "isolates the extraction from typing on both sides in Undo history",
  () =>
    Effect.gen(function* () {
      const view = editor(selected);
      view.dispatch({
        changes: { from: selected.length, insert: " · 2020" },
        userEvent: "input.type",
      });
      view.dispatch({ selection: { anchor: 0, head: selected.length } });
      const call = partialCall("authors", "liquid");
      yield* extractSelection(view, () => Effect.succeed(call));
      view.dispatch({
        changes: { from: call.length, insert: "!" },
        userEvent: "input.type",
      });
      expect(view.undo()).toBe(true);
      expect(view.state.doc.toString()).toBe(`${call} · 2020`);
      expect(view.undo()).toBe(true);
      expect(view.state.doc.toString()).toBe(`${selected} · 2020`);
    }),
);
