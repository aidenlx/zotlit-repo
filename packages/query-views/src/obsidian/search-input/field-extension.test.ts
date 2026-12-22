// @vitest-environment happy-dom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";

import { searchFieldExtension, setAnswerMarks } from "./field-extension.ts";

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

function mount(doc: string) {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      extensions: searchFieldExtension(() => undefined),
    }),
  });
  return view;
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

describe("searchFieldExtension", () => {
  it("marks the text as the search reads it, and the marks that the host gives", () => {
    const view = mount('tag:x -memory "a b" (c OR d) e OR');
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
    const view = mount("memory");
    view.dispatch({ changes: { from: 6, insert: " OR tag:x" } });
    expect(marks(view).map(([kind]) => kind)).toEqual([
      "word",
      "or",
      "key",
      "value",
    ]);
  });
});
