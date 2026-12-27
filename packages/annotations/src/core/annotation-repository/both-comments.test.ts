import { expect, it } from "vitest";

import { bothComments } from "./both-comments.ts";

it.each([
  {
    of: "both, also when one holds the other",
    mine: "mine and more",
    zotero: "mine",
    both: "mine and more\n\nmine",
  },
  { of: "Zotero alone", mine: null, zotero: "Zotero's", both: "Zotero's" },
  { of: "both, one time", mine: "same", zotero: "same", both: "same" },
])("keeps the words of $of", ({ mine, zotero, both }) => {
  expect(bothComments(mine, zotero)).toBe(both);
});
