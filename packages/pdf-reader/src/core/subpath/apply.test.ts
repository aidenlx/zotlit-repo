import { expect, it } from "vitest";

import { passageOffset } from "./apply.ts";

it.for([
  [
    "a third down the view",
    { viewHeight: 900, passageHeight: 20, below: 700 },
    300,
  ],
  [
    "lower near the end of its page, so that the page fills most of the view",
    { viewHeight: 900, passageHeight: 20, below: 100 },
    375,
  ],
  [
    "higher when it is long, so that the message does not cover its end",
    { viewHeight: 900, passageHeight: 600, below: 700 },
    180,
  ],
  [
    "near the top when it is longer than the view",
    { viewHeight: 900, passageHeight: 1200, below: 1300 },
    50,
  ],
] as const)("puts a passage %s", ([, sizes, offset]) => {
  expect(passageOffset(sizes)).toBe(offset);
});
