import { expect, it } from "vitest";

import { djb2a } from "@zotlit/protocol";

import { UNIT_DDL } from "./ddl.ts";
import { UNIT_PREFIX_LENGTHS } from "./unit-limits.ts";
import { UNIT_INDEX_VERSION } from "./units.ts";

it("moves the unit index version with each change of the tables of the unit index, such as its prefix lengths", () => {
  expect(
    {
      version: UNIT_INDEX_VERSION,
      prefixLengths: UNIT_PREFIX_LENGTHS,
      shape: djb2a(JSON.stringify(UNIT_DDL)),
    },
    "A library keeps a unit index of another shape until the unit index version changes. Give UNIT_INDEX_VERSION in units.ts its next version (one step for each release: pnpm lint:format-versions), then write the new values here.",
  ).toEqual({ version: 1, prefixLengths: [5], shape: 3517551668 });
});
