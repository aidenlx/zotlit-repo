import { expect, it } from "vitest";

import { commentPresentation } from "./comment-parts.tsx";

it.each([
  [null, true],
  ["A saved comment", false],
] as const)("presents the comment field for %s", (html, empty) => {
  expect(commentPresentation(html)).toMatchObject({ empty });
});
