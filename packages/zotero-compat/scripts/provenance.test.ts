import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import * as compat from "#index.ts";
import { PROVENANCE } from "#provenance.ts";

const PLACE = regex(
  "^(?:chrome|test|app|resource)/[^\\s:]+(?::\\d+)?(?: \\(.+\\))?$",
);
const SRC = join(import.meta.dirname, "../src");

const rows = Object.entries(PROVENANCE);

describe("the provenance of each export", () => {
  it("has one row for each function that the package exports", () => {
    const ports = Object.entries(compat)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect(Object.keys(PROVENANCE).toSorted()).toEqual(ports.toSorted());
  });

  it.each(rows)("%s names a local test that calls it", (port, { test }) => {
    const source = readFileSync(join(SRC, test), "utf8");
    expect(source).toContain(`${port}(`);
  });

  it.each(rows)(
    "%s cites places of the zotero/zotero tree, not the older copy of the utilities",
    (_port, { client, cases }) => {
      const places = [...client, ...(cases === "hand-derived" ? [] : cases)];
      expect(places.filter((place) => !PLACE.test(place))).toEqual([]);
      // xpcom/translate/modules/utilities is an older copy of the submodule with other line numbers.
      expect(
        places.filter((place) => place.includes("xpcom/translate/modules")),
      ).toEqual([]);
    },
  );
});
