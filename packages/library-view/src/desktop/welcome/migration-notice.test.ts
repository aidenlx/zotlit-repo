import { expect, it } from "vitest";

import { templateMigrationNotice } from "./migration-notice.ts";

it("names the properties a converted document still needs fixed", () => {
  const notice = templateMigrationNotice({
    outcome: "converted",
    document: "zotlit-profile.default.md",
    trashed: ["templates/zotlit-note.liquid.md"],
    pendingCleanup: [],
    kept: [],
    frontmatterFailures: ["Date Added", "Authors"],
  });

  expect(notice).toContain("Date Added, Authors");
  expect(notice).toContain("Edit profile");
});

it.each([
  "create output",
  "update output",
  "filename output",
  "annotation output",
  "main citation output",
  "alternate citation output",
])(
  "does not show the internal name %s of a text that came out different",
  (difference) => {
    const notice = templateMigrationNotice({
      outcome: "refused",
      diagnostic: {
        code: "legacy-render-mismatch",
        message: "",
        difference,
        hint: "",
        files: ["templates/zotlit-note.liquid.md"],
      },
    });

    expect(notice).not.toContain(difference);
  },
);
