import { expect, it } from "vitest";

import pristine from "@zotlit/pristine-zotero/package.json" with { type: "json" };

import { DEFAULT_ZOTERO_VERSION } from "./paired-zotero.ts";

it("the pristine Zotero data comes from the Zotero release that the Paired Zotero runs", () => {
  expect(
    pristine.zotero.version,
    "docs/fixture.md, 'Raise the Zotero release of the Fixture', gives the steps.",
  ).toBe(DEFAULT_ZOTERO_VERSION);
});
