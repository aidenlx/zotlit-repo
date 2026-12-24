import { describe, expect, it } from "vitest";

import {
  markupNodes,
  markupToMarkdown,
  markupToPlainText,
  parseMarkup,
} from "./zt-annot-markup.ts";

describe("parseMarkup", () => {
  it("reads nested pairs, outer before inner", () => {
    expect(
      parseMarkup("a<b>x<i>y</i></b>").map((s) => [s.format, s.from, s.to]),
    ).toEqual([
      ["b", 1, 17],
      ["i", 5, 13],
    ]);
  });

  it("keeps an unmatched or crossing tag as text, as Zotero does", () => {
    expect(parseMarkup("<b>a<i>b</b>c</i>").map((s) => s.format)).toEqual([
      "b",
    ]);
    expect(parseMarkup("x <sup>2 y")).toEqual([]);
  });

  it("matches tags in any case", () => {
    expect(parseMarkup("<B>x</B>").map((s) => s.format)).toEqual(["b"]);
  });

  it("returns offsets into the original text when casing expands span content", () => {
    const text = "<b>İstanbul</b> tail";
    expect(
      parseMarkup(text).map((span) =>
        text.slice(span.contentFrom, span.contentTo),
      ),
    ).toEqual(["İstanbul"]);
  });
});

it("keeps the text of each part, with and without its format", () => {
  const text = "<b>H<sub>2</sub></b>O x<y; List<String> <i></i>İ <I>z";
  expect(markupNodes(text)).toEqual([
    { format: "b", children: ["H", { format: "sub", children: ["2"] }] },
    "O x<y; List<String> ",
    "İ <I>z",
  ]);
  expect(markupToPlainText(text)).toBe("H2O x<y; List<String> İ <I>z");
});

describe("markupToMarkdown", () => {
  it("converts the four supported inline tags", () => {
    expect(markupToMarkdown("a <b>bold</b> and <i>italic</i> word")).toBe(
      "a **bold** and _italic_ word",
    );
  });

  it("keeps sub/sup as HTML (no Markdown equivalent)", () => {
    expect(markupToMarkdown("H<sub>2</sub>O and x<sup>2</sup>")).toBe(
      "H<sub>2</sub>O and x<sup>2</sup>",
    );
  });

  it("promotes literal newlines to hard line breaks instead of collapsing them", () => {
    expect(markupToMarkdown("first line\nsecond line")).toBe(
      "first line  \nsecond line",
    );
  });

  it("returns an empty string for an empty text", () => {
    expect(markupToMarkdown("")).toBe("");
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
  ])("keeps the text after < in %j", (text, markdown) => {
    expect(markupToMarkdown(text)).toBe(markdown);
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
  ])("leaves %j as typed", (text) => {
    expect(markupToMarkdown(text)).toBe(text);
  });

  it.each([
    ["<i>lac</i>Z", "<i>lac</i>Z"],
    ["中<i>文</i> 后", "中<i>文</i> 后"],
    ["<i>“中文”</i>, <b>中文</b>后", "_“中文”_, **中文**后"],
    ["<b>“中文”</b>后", "<b>“中文”</b>后"],
    ["x<b>(a)</b> y", "x<b>(a)</b> y"],
    ["<b>(a)</b>, (<b>(a)</b>)", "**(a)**, (**(a)**)"],
    ["x<b><i>a</i></b>y", "x<b>_a_</b>y"],
    ["x<b> (a) </b>y", "x **(a)** y"],
    ["<b>a<i>b</i></b>", "**a<i>b</i>**"],
    ["<i>a</i><i>b</i>", "_a_<i>b</i>"],
  ])("uses a marker in %j only where Markdown reads it", (text, markdown) => {
    expect(markupToMarkdown(text)).toBe(markdown);
  });

  it.each([
    ["\ta \t b\u00a0c ", "a b\u00a0c"],
    ["a \n\n b", "a  \n  \nb"],
    ["x<b> <I>y </I></b>z", "x **_y_** z"],
    ["a<b> </b>b<sup></sup>c", "a bc"],
  ])("normalizes the white space of %j", (text, markdown) => {
    expect(markupToMarkdown(text)).toBe(markdown);
  });
});
