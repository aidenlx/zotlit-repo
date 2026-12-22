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
