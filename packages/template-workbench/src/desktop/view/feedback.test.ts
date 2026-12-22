import { expect, it } from "vitest";

import { unpackedPartialNotices } from "./feedback.ts";

it("gives one notice for each outcome group, in order, with its names", () => {
  expect(
    unpackedPartialNotices({
      written: ["authors", "title"],
      kept: ["venue-line"],
      otherCase: ["Abstract"],
      refused: ["pages"],
    }),
  ).toEqual([
    expect.stringContaining("authors, title"),
    expect.stringContaining("venue-line"),
    expect.stringContaining("Abstract"),
    expect.stringContaining("pages"),
  ]);
});
