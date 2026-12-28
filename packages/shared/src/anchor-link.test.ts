import { describe, expect, it } from "vitest";

import {
  formatAnchorSubpath,
  formatReadableAnchorSubpath,
  parseAnchorSubpath,
} from "./anchor-link.ts";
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

it("writes the characters of a passage as they are, and the Reader reads them back", () => {
  const anchor: DurableAnchor<PdfLocator> = {
    exact: "注意力 (n = 40) & 50% [2] é 𠮷",
    prefix: "",
    suffix: "",
    hint: { kind: "pdf", pageIndex: 3, at: 0.25 },
  };
  const link = formatReadableAnchorSubpath(anchor);
  expect(link).toContain("注意力");
  expect(link).not.toMatch(/[\s()[\]]/u);
  expect(parseAnchorSubpath(link)).toEqual(anchor);
  expect(parseAnchorSubpath(new URL(`file:///a.pdf${link}`).hash)).toEqual(
    anchor,
  );
});
