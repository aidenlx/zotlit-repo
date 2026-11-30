import { expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { profileImportPartials } from "./import-profile-modal.ts";

it("lists written, refused and differently cased partials separately and offers only conflicts for replacement", () => {
  expect(
    profileImportPartials([
      { name: "../../../escape", verdict: "refused", document: "Escaped" },
      { name: "Authors", verdict: "other-case", document: "Theirs" },
      { name: "year", verdict: "write", document: "Year" },
      { name: "date", verdict: "write", document: "Date" },
      { name: "authors", verdict: "conflict", document: "Authors" },
    ]),
  ).toEqual({
    summaries: [
      m.profile_import_partials({ names: "year, date" }),
      m.profile_import_partials_refused({ names: "../../../escape" }),
      m.profile_import_partials_other_case({ names: "Authors" }),
    ],
    conflicts: ["authors"],
  });
  expect(profileImportPartials([])).toEqual({ summaries: [], conflicts: [] });
});
