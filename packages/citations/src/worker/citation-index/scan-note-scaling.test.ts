import { expect, it } from "vitest";

import { scanNote } from "./scan-note.ts";

it.each([
  {
    name: "unmatched inline openers",
    source: (count: number) => `${"$x ".repeat(count)}[[Note]]`,
    links: ["Note"],
  },
  {
    name: "invalid display closer runs",
    source: (count: number) => `$$\n${"$".repeat(count)} x\n[[Note]]`,
    links: [],
  },
])(
  "scans long runs of $name without treating the wrong spans as links",
  ({ source, links }) => {
    for (const count of [2_000, 4_000, 8_000, 16_000]) {
      expect(scanNote(source(count)).wikilinks.map((link) => link.raw)).toEqual(
        links,
      );
    }
  },
);
