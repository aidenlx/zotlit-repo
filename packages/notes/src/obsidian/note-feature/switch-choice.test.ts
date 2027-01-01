import { expect, it } from "vitest";

import { importedNotesChoice } from "./switch-choice.ts";

it("offers no Imported Note switch when the note has no Imported Notes", () => {
  expect(importedNotesChoice([])).toEqual({ kind: "none" });
});
