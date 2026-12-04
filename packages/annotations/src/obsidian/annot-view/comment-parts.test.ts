import { expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { commentPresentation } from "./comment-parts.tsx";

it.each([
  [null, true],
  ["A saved comment", false],
] as const)("presents the comment field for %s", (html, empty) => {
  expect(commentPresentation(html)).toEqual({
    empty,
    label: m.annot_view_card_comment_label(),
    placeholder: m.annot_view_card_comment_placeholder(),
  });
});
