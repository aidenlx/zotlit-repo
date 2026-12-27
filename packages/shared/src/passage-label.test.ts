import { describe, expect, it } from "vitest";

import { markdownLink, passageLabel, wikilinkAlias } from "./passage-label.ts";

describe("the label of a passage link", () => {
  it.for<[what: string, quote: string, label: string]>([
    [
      "ends a long quote after a whole word",
      "The rats move slowly through the maze when the light is on.",
      "p. 9 · The rats move slowly through the maze…",
    ],
    [
      "divides no word at its hyphen",
      "Each of the studies was in this meta-analysis of sleep",
      "p. 9 · Each of the studies was in this…",
    ],
    [
      "counts a wide character as two",
      "地下水中的硝酸盐浓度随着季节变化而显著升高并影响饮用水安全",
      "p. 9 · 地下水中的硝酸盐浓度随着季节变化而显著…",
    ],
    [
      "keeps a short quote whole, on one line, with no mark of a cut before it",
      "…move\n slowly.",
      "p. 9 · move slowly.",
    ],
    [
      "cuts a word that is longer than a label",
      "x".repeat(60),
      `p. 9 · ${"x".repeat(40)}…`,
    ],
    ["has only the page with no quote", "", "p. 9"],
  ])("%s", ([, quote, label]) => {
    expect(passageLabel("p. 9", quote)).toBe(label);
  });

  it("escapes what a note reads as markup", () => {
    expect(markdownLink("p. 9 · see [1] | a*b* #x @smith", "zotero://x")).toBe(
      String.raw`[p. 9 · see \[1\] \| a\*b\* \#x \@smith](zotero://x)`,
    );
  });

  it("puts nothing in a wikilink that ends it", () => {
    expect(wikilinkAlias("p. 9 · see [1] | a*b*")).toBe(
      "p. 9 · see (1) / a*b*",
    );
  });
});
