import type { ReaderZoom } from "#/core/types.ts";
import { expect, it } from "vitest";

import { isFit } from "#/core/state/zoom.ts";

it.each<readonly [ReaderZoom, boolean]>([
  ["page-width", true],
  ["page-fit", true],
  ["page-height", true],
  [1.5, false],
])("lets the arrow keys turn the page at the zoom %s: %s", (zoom, expected) => {
  expect(isFit(zoom)).toBe(expected);
});
