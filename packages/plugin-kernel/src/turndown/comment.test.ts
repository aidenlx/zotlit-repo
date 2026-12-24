// @vitest-environment happy-dom
import TurndownService from "turndown";
import { describe, expect, it } from "vitest";

import { commentToMarkdown, createCommentTurndown } from "./comment.ts";

const md = (html: string): string =>
  commentToMarkdown(createCommentTurndown(TurndownService), html);

describe("commentToMarkdown", () => {
  it("converts the four supported inline tags", () => {
    expect(md("a <b>bold</b> and <i>italic</i> word")).toBe(
      "a **bold** and _italic_ word",
    );
  });

  it("keeps sub/sup as HTML (no Markdown equivalent)", () => {
    expect(md("H<sub>2</sub>O and x<sup>2</sup>")).toBe(
      "H<sub>2</sub>O and x<sup>2</sup>",
    );
  });

  it("promotes literal newlines to hard line breaks instead of collapsing them", () => {
    expect(md("first line\nsecond line")).toBe("first line  \nsecond line");
  });

  it("returns an empty string for an empty comment", () => {
    expect(md("")).toBe("");
  });

  it.each([
    ["x<y", "x&lt;y"],
    ["x<y and more words\nsecond line", "x&lt;y and more words  \nsecond line"],
    ["n<N, k>3", "n&lt;N, k>3"],
    ["List<String> type", "List&lt;String> type"],
    ["<b>bold</b> x<y <i>it</i>", "**bold** x&lt;y _it_"],
    ["a<b>c", "a&lt;b>c"],
    ["<b>a<i>b</b>c</i>", "**a&lt;i>b**c&lt;/i>"],
    ["$5 x<y costs $6", "$5 x&lt;y costs $6"],
    ["$x<y$5", "$x&lt;y$5"],
    ["``a `b<c`", "``a `b<c`"],
    ["`a\n\nb<c`", "`a  \n  \nb&lt;c`"],
    ["\\$x<y\\$", "\\$x&lt;y\\$"],
  ])("keeps the text after < in %j", (comment, markdown) => {
    expect(md(comment)).toBe(markdown);
  });

  it.each([
    "x&lt;y",
    "AT&T",
    "x < y",
    "p<0.05",
    "p<.05",
    "see <https://a.b>",
    "`a<b` and ``c`<d``",
    "$x<y$ and $$x <y $$",
    "a\\<b",
  ])("leaves %j as typed", (comment) => {
    expect(md(comment)).toBe(comment);
  });

  it.each([
    ["\ta \t b\u00a0c ", "a b\u00a0c"],
    ["a \n\n b", "a  \n  \nb"],
    ["x<b> <I>y </I></b>z", "x **_y_** z"],
    ["a<b> </b>b<sup></sup>c", "a bc"],
  ])("normalizes the white space of %j", (comment, markdown) => {
    expect(md(comment)).toBe(markdown);
  });
});
