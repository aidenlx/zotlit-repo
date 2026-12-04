// @vitest-environment happy-dom
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { nativeCompletion } from "./native-completion.ts";

it("writes a code span of a row's description as code", () => {
  const presentation = nativeCompletion(() => ({
    note: "Whether the value has the named value type; `any` names every type.",
  }));
  const note = presentation.addToOptions!.find(
    ({ position }) => position === 70,
  )!;
  const cell = note.render(
    { label: "isType" },
    stubService<EditorState>("EditorState", {}),
    stubService<EditorView>("EditorView", {}),
  ) as HTMLElement;
  expect(cell.matches(".suggestion-note")).toBe(true);
  expect(cell.textContent).toBe(
    "Whether the value has the named value type; any names every type.",
  );
  expect([...cell.querySelectorAll("code")].map((n) => n.textContent)).toEqual([
    "any",
  ]);
});
