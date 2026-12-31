import { EditorSelection } from "@codemirror/state";
import { showTooltip } from "@codemirror/view";
import { expect, it } from "vitest";

import { headlessEditor } from "./__fixtures__.ts";
import { popupTakesKey } from "./field-popup.ts";
import { signatureHint } from "./signature-hint-tooltip.ts";

function editor(doc: string) {
  const { view } = headlessEditor({
    doc,
    extensions: signatureHint({ receiver: () => ({ type: "string" }) }),
  });
  return {
    view,
    caretAfter(text: string) {
      view.dispatch({ selection: EditorSelection.cursor(text.length) });
    },
    hint: () => view.state.facet(showTooltip)[0] ?? null,
  };
}

it("closes on Escape, and opens again as the caret moves", () => {
  const field = editor("title.slice(1, 2)");
  field.caretAfter("title.slice(");
  const escape = () =>
    popupTakesKey({ key: "Escape" } as KeyboardEvent, field.view);
  expect(field.hint()).not.toBeNull();

  expect(escape()).toBe(true);
  expect(field.hint()).toBeNull();
  expect(escape()).toBe(false);

  field.caretAfter("title.slice(1, ");
  expect(field.hint()).not.toBeNull();
});

it("stays at the bracket of the call as the caret moves through its arguments, and moves to an inner call", () => {
  const field = editor("title.slice(title.lower(), 2)");
  const at = (text: string) => {
    field.caretAfter(text);
    return field.hint()?.pos;
  };
  expect(at("title.slice(")).toBe("title.slice".length);
  expect(at("title.slice(title")).toBe("title.slice".length);
  expect(at("title.slice(title.lower(")).toBe("title.slice(title.lower".length);
  expect(at("title.slice(title.lower(), ")).toBe("title.slice".length);
});
