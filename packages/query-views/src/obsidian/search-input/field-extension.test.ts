// @vitest-environment happy-dom
import { undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearText,
  replaceText,
  searchFieldExtension,
  setAnswerMarks,
} from "./field-extension.ts";

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

function mount(doc: string, onEnter = vi.fn<(text: string) => void>()) {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      extensions: searchFieldExtension(onEnter),
    }),
  });
  return { view, onEnter };
}

const marks = (editor: EditorView) =>
  Array.from(
    editor.contentDOM.querySelectorAll<HTMLElement>("[data-search-mark]"),
    (element) => [
      element.dataset.searchMark,
      editor.state.sliceDoc(
        editor.posAtDOM(element, 0),
        editor.posAtDOM(element, element.childNodes.length),
      ),
    ],
  );

const enter = (editor: EditorView, init: KeyboardEventInit = {}) =>
  editor.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );

describe("searchFieldExtension", () => {
  it("marks the text as the search reads it, and the marks that the host gives", () => {
    const { view } = mount('tag:x -memory "a b" (c OR d) e OR');
    view.dispatch({
      effects: setAnswerMarks.of([{ from: 4, to: 5, kind: "unknown" }]),
    });
    const byText = (a: unknown[], b: unknown[]) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b));
    expect(marks(view).toSorted(byText)).toEqual(
      [
        ["key", "tag:"],
        ["value", "x"],
        ["unknown", "x"],
        ["excluded", "-memory"],
        ["phrase", '"a b"'],
        ["parenthesis", "("],
        ["word", "c"],
        ["or", "OR"],
        ["word", "d"],
        ["parenthesis", ")"],
        ["word", "e"],
        ["skipped-or", "OR"],
      ].toSorted(byText),
    );
  });

  it("marks the text again after each change", () => {
    const { view } = mount("memory");
    view.dispatch({ changes: { from: 6, insert: " OR tag:x" } });
    expect(marks(view).map(([kind]) => kind)).toEqual([
      "word",
      "or",
      "key",
      "value",
    ]);
  });

  it("submits the text on Enter, and not while an input method composes", () => {
    const { view, onEnter } = mount("注意");
    enter(view, { isComposing: true });
    expect(onEnter).not.toHaveBeenCalled();
    enter(view);
    expect(onEnter).toHaveBeenCalledExactlyOnceWith("注意");
    expect(view.state.doc.toString()).toBe("注意");
  });

  it("keeps a pasted text with line breaks on one line", () => {
    const { view } = mount("a");
    view.dispatch({ changes: { from: 1, insert: "\nb\r\n  c" } });
    expect(view.state.doc.toString()).toBe("a b c");
  });

  it("undoes a clear and a whole replacement in one step each", () => {
    const { view } = mount("");
    view.dispatch({
      changes: { from: 0, insert: "a" },
      userEvent: "input.type",
    });
    view.dispatch({
      changes: { from: 1, insert: "b" },
      userEvent: "input.type",
    });
    replaceText(view, "tag:x");
    clearText(view);
    const texts = [view.state.doc.toString()];
    for (let step = 0; step < 2; step++) {
      undo(view);
      texts.push(view.state.doc.toString());
    }
    expect(texts).toEqual(["", "tag:x", "ab"]);
  });
});
