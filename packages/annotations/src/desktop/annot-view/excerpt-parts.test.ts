import { expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { pageChipPresentation } from "./excerpt-parts.tsx";

const href = "obsidian://zotlit?annotation=AAAA1111";
it.each([
  ["12", m.annot_view_open_page_number({ page: "12" })],
  ["Plate 3", m.annot_view_open_page_label({ label: "Plate 3" })],
  [null, m.annot_view_open_page()],
] as const)("names the page link for %s", (page, name) => {
  expect(pageChipPresentation(page, href)).toEqual({
    kind: "link",
    href,
    name,
  });
});
it.each([
  ["12", m.annot_view_page_name({ page: "12" })],
  ["Plate 3", "Plate 3"],
] as const)("names the page image for %s", (page, name) => {
  expect(pageChipPresentation(page, undefined)).toEqual({
    kind: "image",
    name,
  });
});
it("leaves an unlinked chip without an image role when its page is absent", () => {
  expect(pageChipPresentation(null, undefined)).toEqual({ kind: "unlabelled" });
});
