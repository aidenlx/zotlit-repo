import { expect, it } from "vitest";

import { fromFirstMatch } from "@zotlit/plugin-kernel/match-snippet.ts";

import { drawnMarkup, styledSegments } from "./title-markup.ts";

const marked = (text: string, ...words: readonly string[]) => ({
  text,
  ranges: words.map((word): [number, number] => {
    const start = text.indexOf(word);
    return [start, start + word.length];
  }),
});

it.each([
  ["The <i>Drosophila</i> genome", "The Drosophila genome", ["i:Drosophila"]],
  ["H<sub>2</sub>O at 10<sup>3</sup> m", "H2O at 103 m", ["sub:2", "sup:3"]],
  [
    'Of <span style="font-variant:small-caps;">Lévi</span>-Strauss and <span class="nocase">pH</span>',
    "Of Lévi-Strauss and pH",
    ["small-caps:Lévi", "nocase:pH"],
  ],
  ["<b>In <i>vivo</i></b> trials", "In vivo trials", ["b:In vivo", "i:vivo"]],
  ["Is a <i>b and c</b>?", "Is a <i>b and c</b>?", []],
  ["<i>One <b>two</i>", "One <b>two", ["i:One <b>two"]],
  ["p<0.05 and <em>q</em>", "p<0.05 and <em>q</em>", []],
])("reads the tags of %s", (text, plain, styled) => {
  const drawn = drawnMarkup({ text, ranges: [] });
  expect(drawn.text).toBe(plain);
  expect(
    drawn.spans.map(
      ({ style, from, to }) => `${style}:${plain.slice(from, to)}`,
    ),
  ).toEqual(styled);
});

it("keeps each range on its words, also a range that holds a tag", () => {
  const drawn = drawnMarkup(
    marked("On <i>E. coli</i> and H<sub>2</sub>O", "coli", "H<sub>2</sub>O"),
  );
  expect(drawn.ranges.map(([from, to]) => drawn.text.slice(from, to))).toEqual([
    "coli",
    "H2O",
  ]);
});

it("gives the styles of each run, also after a cut in front of the first match", () => {
  const drawn = drawnMarkup(
    marked(
      "A long start of a text that stands before the <i>visual match</i> here",
      "match",
    ),
  );
  expect(
    styledSegments(drawn, fromFirstMatch(drawn.text, drawn.ranges)),
  ).toEqual([
    { marked: false, runs: [{ text: "…", styles: [] }] },
    {
      marked: false,
      runs: [
        { text: "the ", styles: [] },
        { text: "visual ", styles: ["i"] },
      ],
    },
    { marked: true, runs: [{ text: "match", styles: ["i"] }] },
    { marked: false, runs: [{ text: " here", styles: [] }] },
  ]);
});
