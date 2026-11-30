import { expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  profileDraftStatus,
  profileInheritance,
} from "./draft-presentation.ts";

it("keeps the initial name hint neutral and reports an edited collision before an unavailable preview", () => {
  expect(
    profileDraftStatus(
      { kind: "invalid-name", message: "Enter a name" },
      { nameEdited: false, saving: false },
    ),
  ).toEqual({
    message: "Enter a name",
    tone: "muted",
    disabled: true,
  });
  expect(
    profileDraftStatus(
      { kind: "invalid-name", message: "Name already used" },
      { nameEdited: true, saving: false, previewProblem: "No preview" },
    ),
  ).toEqual({
    message: "Name already used",
    tone: "error",
    disabled: true,
  });
});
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
it("names only the inherited fields, in the prepared order", () => {
  expect(profileInheritance(["folder", "citationStyle", "look"])).toBe(
    m.settings_profile_inheritance({
      values: [
        m.settings_profile_folder_name(),
        m.settings_profile_citation_style_name(),
        m.settings_profile_look_name(),
      ].join(", "),
    }),
  );
  expect(profileInheritance([])).toBe("");
});
