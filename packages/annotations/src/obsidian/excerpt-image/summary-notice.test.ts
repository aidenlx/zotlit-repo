import { expect, it } from "vitest";

import { reportedCounts } from "./summary-notice.ts";

it("reports only the kinds of image that the operation met", () => {
  expect(reportedCounts({ zotero: 0, unchecked: 2, unavailable: 0 })).toEqual([
    { kind: "unchecked", count: 2 },
  ]);
  expect(
    reportedCounts({
      zotero: 1,
      unchecked: 0,
      unavailable: 0,
      notRefreshed: 3,
    }),
  ).toEqual([
    { kind: "zotero", count: 1 },
    { kind: "notRefreshed", count: 3 },
  ]);
});
