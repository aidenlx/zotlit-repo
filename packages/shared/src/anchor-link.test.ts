import { describe, expect, it } from "vitest";

import { formatAnchorSubpath, parseAnchorSubpath } from "./anchor-link.ts";
import type { DurableAnchor, PdfLocator } from "./anchor.ts";

const ANCHOR: DurableAnchor<PdfLocator> = {
  exact: "p < 0.05 & 80% of (all) sites",
  prefix: "We found ",
  suffix: ", 地下水 # 1",
  hint: { kind: "pdf", pageIndex: 1 },
};

describe("a link to a passage", () => {
  it.for<[string, DurableAnchor<PdfLocator>]>([
    ["with only the text", ANCHOR],
    [
      "with each hint",
      {
        ...ANCHOR,
        hint: { ...ANCHOR.hint, endPageIndex: 2, at: 0.43, md5: "0123abcd" },
      },
    ],
  ])("comes back %s", ([, anchor]) => {
    expect(parseAnchorSubpath(formatAnchorSubpath(anchor))).toEqual(anchor);
  });

  it("has a short height and only the start of the MD5", () => {
    const hint = {
      ...ANCHOR.hint,
      at: 0.4321,
      md5: "0123456789abcdef0123456789abcdef",
    };
    expect(formatAnchorSubpath({ ...ANCHOR, hint })).toMatch(
      /&at=0\.43&md5=01234567$/,
    );
  });

  it("is a link to the page when it has no text", () => {
    expect(formatAnchorSubpath({ ...ANCHOR, exact: "" })).toBe("#page=2");
  });

  it("closes no Markdown link and no Wikilink with its text", () => {
    expect(
      formatAnchorSubpath({ ...ANCHOR, exact: "(a) [b] | c" }),
    ).not.toMatch(/[()[\]| ]/);
  });

  it.for([
    "#page=2",
    "#page=2&selection=1,2,3,4",
    "#page=2&zt-annotation=FDRFQ7C2",
    "#exact=sites",
    "#page=0&exact=sites",
    "#page=x&exact=sites",
    "#page=2&exact=",
  ])("is not %s", (subpath) => {
    expect(parseAnchorSubpath(subpath)).toBeNull();
  });

  it.for(["end-page=1", "end-page=9", "at=2", "at=x", "md5=x"])(
    "keeps its text without the broken hint %s",
    (hint) => {
      expect(parseAnchorSubpath(`#page=2&exact=sites&${hint}`)).toEqual({
        exact: "sites",
        prefix: "",
        suffix: "",
        hint: { kind: "pdf", pageIndex: 1 },
      });
    },
  );
});
