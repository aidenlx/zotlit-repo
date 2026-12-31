import { expect, it } from "vitest";

import {
  AUTHOR_TITLE_LABELS,
  CITATION_POPOVER,
  COLOR_CITATION_LINKS,
  displayRows,
} from "./display.ts";

it.each([
  ["with", true, [COLOR_CITATION_LINKS, CITATION_POPOVER, AUTHOR_TITLE_LABELS]],
  ["without", false, [COLOR_CITATION_LINKS, AUTHOR_TITLE_LABELS]],
] as const)(
  "gives the display rows of a host %s a Citation Popover",
  (_host, citationPopover, keys) => {
    expect(displayRows(citationPopover).map(({ key }) => key)).toEqual(keys);
  },
);
