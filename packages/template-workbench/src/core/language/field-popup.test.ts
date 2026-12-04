// @vitest-environment happy-dom
import {
  completionStatus,
  selectedCompletionIndex,
  startCompletion,
} from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import { documentFocus, editorStates } from "./__fixtures__.ts";
import type { FieldPopupKeys } from "./field-popup.ts";
import { fieldPopupKeyHost } from "./field-popup.ts";
import type { ExpressionVocabulary } from "./filter-expression-completion.ts";
import { filterExpressionCompletion } from "./filter-expression-completion.ts";
import { filterExpressionLanguage } from "./filter-expression.ts";

const VOCABULARY: ExpressionVocabulary = {
  fields: [{ path: "title", label: "Title", type: "string" }],
  context: [],
  formulas: [],
};

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function editor(doc: string, extension: Extension) {
  const focus = documentFocus();
  const states = editorStates();
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [extension, states.extension],
    }),
  });
  view.focus();
  return {
    view,
    text: () => view.state.doc.toString(),
    listOpen: () => selectedCompletionIndex(view.state) !== null,
    async open() {
      vi.useFakeTimers({ toFake: ["Date"] });
      startCompletion(view);
      await states.when(
        view,
        (state) => selectedCompletionIndex(state) !== null,
      );
      vi.advanceTimersByTime(75);
    },
    press(key: string, init: KeyboardEventInit = {}) {
      const event = new KeyboardEvent("keydown", {
        key,
        cancelable: true,
        bubbles: true,
        ...init,
      });
      view.contentDOM.dispatchEvent(event);
      return event.defaultPrevented;
    },
    [Symbol.dispose]() {
      view.destroy();
      focus[Symbol.dispose]();
    },
  };
}

const DOC = "titl";
const COMPLETION = [
  filterExpressionLanguage,
  filterExpressionCompletion(() => VOCABULARY),
];
const ACCEPTED = "title";

describe("the editor state signal", () => {
  it("resolves at the first update that holds, and at once when it already holds", async () => {
    const states = editorStates();
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: "a", extensions: states.extension }),
    });
    using _view = { [Symbol.dispose]: () => view.destroy() };
    await states.when(view, (state) => state.doc.length === 1);
    const checked: number[] = [];
    const longer = states.when(view, (state) => {
      checked.push(state.doc.length);
      return state.doc.length === 3;
    });
    view.dispatch({ changes: { from: 1, insert: "b" } });
    view.dispatch({ changes: { from: 2, insert: "c" } });
    view.dispatch({ changes: { from: 3, insert: "d" } });
    await longer;
    expect(checked).toEqual([1, 2, 3]);
  });
});

describe("Expression Completion", () => {
  it.each(["Tab", "Enter"])("takes the selected option on %s", async (key) => {
    using field = editor(DOC, COMPLETION);
    await field.open();
    expect(field.press(key)).toBe(true);
    expect(field.text().startsWith(ACCEPTED)).toBe(true);
    expect(field.listOpen()).toBe(false);
  });

  it("closes the list on Escape and takes the key", async () => {
    using field = editor(DOC, COMPLETION);
    await field.open();
    expect(field.press("Escape")).toBe(true);
    expect(field.listOpen()).toBe(false);
    expect(field.text()).toBe(DOC);
    expect(field.press("Escape")).toBe(false);
  });

  it("leaves Shift-Tab to move focus while the list stands", async () => {
    using field = editor(DOC, COMPLETION);
    await field.open();
    expect(field.press("Tab", { shiftKey: true })).toBe(false);
    expect(field.text()).toBe(DOC);
  });

  it("leaves Tab and Enter alone while no list stands", () => {
    using field = editor(DOC, COMPLETION);
    expect(completionStatus(field.view.state)).toBeNull();
    expect(field.press("Tab")).toBe(false);
    expect(field.text()).toBe(DOC);
  });

  it("takes no key while an IME composition runs", async () => {
    using field = editor(DOC, COMPLETION);
    await field.open();
    field.view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    expect(field.view.compositionStarted).toBe(true);
    expect(field.press("Tab")).toBe(false);
    expect(field.press("Escape")).toBe(false);
    expect(field.text()).toBe(DOC);
  });
});

describe("a host that owns the keys", () => {
  function fakeHost() {
    const holds: { keys: FieldPopupKeys; released: boolean }[] = [];
    return {
      holds,
      extension: fieldPopupKeyHost.of((keys) => {
        const hold = { keys, released: false };
        holds.push(hold);
        return () => {
          hold.released = true;
        };
      }),
      standing: () => holds.filter((hold) => !hold.released),
    };
  }

  it("lets go when the editor goes", async () => {
    const host = fakeHost();
    const field = editor(DOC, [COMPLETION, host.extension]);
    await field.open();
    expect(host.holds).toHaveLength(1);
    field[Symbol.dispose]();
    expect(host.holds[0]!.released).toBe(true);
  });

  it("hands the keys over again as the field takes focus, after the host let go of them on its own", async () => {
    const host = fakeHost();
    using field = editor(DOC, [COMPLETION, host.extension]);
    await field.open();
    const [first] = host.standing();
    first!.released = true;
    first!.keys.released();
    expect(host.standing()).toHaveLength(0);

    field.view.contentDOM.dispatchEvent(new FocusEvent("focus"));
    const [again] = host.standing();
    expect(again?.keys).not.toBe(first!.keys);
    expect(again!.keys.accept()).toBe(true);
    expect(field.text()).toBe(ACCEPTED);
  });
});
