import type { Extension } from "@codemirror/state";
// @vitest-environment happy-dom
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, ViewPlugin, showTooltip } from "@codemirror/view";
import { expect, it } from "vitest";

import { documentFocus } from "./__fixtures__/language.ts";
import { filterExpressionLanguage } from "./filter-expression.ts";
import {
  SIGNATURE_HINT_CLASS,
  signatureHint,
} from "./signature-hint-tooltip.ts";
import { signatureAt } from "./signature-hint.ts";

function editor(doc: string, extra: Extension = []) {
  const parent = document.body.appendChild(document.createElement("div"));
  let focusChanged = Promise.withResolvers<void>();
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        filterExpressionLanguage,
        signatureHint({ receiver: () => ({ type: "string" }) }),
        EditorView.updateListener.of((update) => {
          if (!update.focusChanged) return;
          focusChanged.resolve();
          focusChanged = Promise.withResolvers();
        }),
        extra,
      ],
    }),
  });
  const focus = documentFocus();
  view.focus();
  return {
    view,
    caret(pos: number) {
      view.dispatch({ selection: EditorSelection.cursor(pos) });
    },
    async blur() {
      const told = focusChanged.promise;
      view.contentDOM.blur();
      await told;
    },
    hint: () => {
      const hint = parent.querySelector<HTMLElement>(
        `.${SIGNATURE_HINT_CLASS}`,
      );
      return hint && hint.style.visibility !== "hidden" ? hint : null;
    },
    [Symbol.dispose]() {
      view.destroy();
      focus[Symbol.dispose]();
      parent.remove();
    },
  };
}

it("closes on Escape before the host hears it", () => {
  using field = editor("title.slice(1, 2)");
  field.caret("title.slice(".length);
  const escape = () => {
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    });
    field.view.contentDOM.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(field.hint()).not.toBeNull();

  expect(escape()).toBe(true);
  expect(field.hint()).toBeNull();
  expect(escape()).toBe(false);

  field.caret("title.slice(1, ".length);
  expect(field.hint()).not.toBeNull();
});

it("stays in place at the call's bracket while the caret moves through its arguments", () => {
  using field = editor("title.slice(1, 2)");
  const anchor = () => field.view.state.facet(showTooltip)[0]?.pos;
  const activeParameter = () =>
    signatureAt(
      field.view.state.doc.toString(),
      field.view.state.selection.main.head,
      { receiver: () => ({ type: "string" }) },
    )?.signatures[0]?.active;
  field.caret("title.slice(1".length);
  const hint = field.hint();
  expect(hint).not.toBeNull();
  expect(anchor()).toBe("title.slice".length);
  expect(activeParameter()).toBe(0);

  field.caret("title.slice(1, ".length);
  expect(field.hint()).toBe(hint);
  expect(anchor()).toBe("title.slice".length);
  expect(activeParameter()).toBe(1);
  expect(hint!.querySelectorAll("mark")).toHaveLength(1);
});

it("moves to the bracket of the inner call as the caret enters it", () => {
  using field = editor("title.slice(title.lower(), 2)");
  field.caret("title.slice(".length);
  expect(field.view.state.facet(showTooltip)[0]?.pos).toBe(
    "title.slice".length,
  );
  field.caret("title.slice(title.lower(".length);
  expect(field.view.state.facet(showTooltip)[0]?.pos).toBe(
    "title.slice(title.lower".length,
  );
});

it("hides when the editor loses focus", async () => {
  using field = editor("title.slice(1, 2)");
  field.caret("title.slice(1".length);
  expect(field.hint()).not.toBeNull();
  await field.blur();
  expect(field.hint()).toBeNull();
});

it("shows while another extension reconfigures the editor as it takes focus", () => {
  const placement = new Compartment();
  using field = editor(
    "title.slice(1, 2)",
    ViewPlugin.define(() => ({}), {
      eventHandlers: {
        focus(_event, view) {
          view.dispatch({ effects: placement.reconfigure([]) });
        },
      },
      provide: () => placement.of([]),
    }),
  );
  field.caret("title.slice(1".length);
  expect(field.hint()).not.toBeNull();
});
