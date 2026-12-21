import { expect, it } from "vitest";

import { profileImportPartials } from "./import-profile-modal.ts";

it("lists written, refused and differently cased partials separately and offers only conflicts for replacement", () => {
  const result = profileImportPartials([
    { name: "../../../escape", verdict: "refused", document: "Escaped" },
    { name: "Authors", verdict: "other-case", document: "Theirs" },
    { name: "year", verdict: "write", document: "Year" },
    { name: "date", verdict: "write", document: "Date" },
    { name: "authors", verdict: "conflict", document: "Authors" },
  ]);
  expect(result.conflicts).toEqual(["authors"]);
  expect(result.summaries).toHaveLength(3);
  expect(profileImportPartials([])).toEqual({ summaries: [], conflicts: [] });
});
