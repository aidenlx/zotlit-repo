import { expect, it } from "vitest";

import { profileDraftStatus } from "./draft-presentation.ts";

it("accepts a prepared draft once its required preview is ready and blocks another save while saving", () => {
  expect(
    profileDraftStatus(undefined, {
      nameEdited: true,
      saving: false,
      previewProblem: "No preview",
    }),
  ).toEqual({
    message: "No preview",
    tone: "muted",
    disabled: true,
  });
  expect(
    profileDraftStatus(undefined, { nameEdited: true, saving: false }),
  ).toEqual({
    message: "",
    tone: "muted",
    disabled: false,
  });
  expect(
    profileDraftStatus(undefined, { nameEdited: true, saving: true }).disabled,
  ).toBe(true);
});

it("shows a name problem as a neutral hint until the name is edited", () => {
  const constraint = { kind: "invalid-name", message: "Enter a name" } as const;
  expect(
    profileDraftStatus(constraint, { nameEdited: false, saving: false }),
  ).toEqual({ message: "Enter a name", tone: "muted", disabled: true });
  expect(
    profileDraftStatus(constraint, { nameEdited: true, saving: false }),
  ).toEqual({ message: "Enter a name", tone: "error", disabled: true });
});
