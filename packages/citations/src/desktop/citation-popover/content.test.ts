import type { CitationEntryBlock } from "#obsidian/citation-popover/blocks.ts";
import { expect, it } from "vitest";

import { entryActions } from "./content.tsx";

const entry = (
  overrides: Partial<CitationEntryBlock> = {},
): CitationEntryBlock => ({
  kind: "entry",
  citekey: "doe2024",
  marker: undefined,
  serial: undefined,
  content: [{ t: "Str", c: "Doe (2024)." }],
  summary: "Doe (2024): Book",
  itemKey: "BOOK0001",
  groupID: null,
  attachments: [],
  ...overrides,
});

it.each([
  [[], ["note", "zotero", "library"]],
  ["unreadable", ["note", "zotero", "library", "attachment"]],
] as const)("offers actions for attachments %o", (attachments, expected) => {
  expect(entryActions(entry({ attachments }))).toEqual(expected);
});
