import type { StructuredChar } from "#chars.ts";
import { expect, it } from "vitest";

import type { PdfSpan } from "./page-run.ts";
import { sentenceAt, sentencesAround } from "./sentence.ts";

/** A line that Zotero's line rule starts in the middle of a printed row. */
interface RestOfRow {
  readonly text: string;
  readonly column: number;
  readonly rise: number;
}

function charsOf(...lines: (string | RestOfRow)[]): StructuredChar[] {
  let row = -1;
  return lines.flatMap((line) => {
    if (typeof line === "string") row++;
    const {
      text,
      column: firstColumn,
      rise,
    } = typeof line === "string" ? { text: line, column: 0, rise: 0 } : line;
    const printed = Array.from(text.replace("¶", ""));
    const y = 700 - row * 10 + rise;
    const columns = printed.flatMap((c, column) => (c === " " ? [] : [column]));
    return columns.map((column, at): StructuredChar => {
      const isLast = at === columns.length - 1;
      const c = printed[column]!;
      const x = (firstColumn + column) * 5;
      const rect = [x, y, x + 5, y + 8] as const;
      return {
        c,
        u: c,
        rect,
        inlineRect: rect,
        offset: at,
        fontSize: 8,
        fontName: "Times",
        baseline: y,
        rotation: 0,
        clipped: false,
        spaceAfter: printed[column + 1] === " ",
        lineBreakAfter: isLast,
        paragraphBreakAfter: isLast && text.endsWith("¶"),
        ignorable: isLast && c === "-",
      };
    });
  });
}

const lettersOf = (chars: readonly StructuredChar[]) =>
  chars.map(({ c }) => c).join("");

it("joins the same sentence from either page past a footnote, folio, head and caption", () => {
  const pages = [
    charsOf("Ice melts. Marsh et al. found sedi-¶", "1 A note.¶", "42"),
    charsOf(
      "River Studies 43¶",
      "Figure 2. The lake.¶",
      "ment in a lake. Ice forms.",
    ),
  ];
  const read = (page: number) => pages[page] ?? null;
  const expected = placeOf(pages, [
    "Marsh et al. found sedi-",
    "ment in a lake.",
  ]);
  for (const { pageIndex, start } of expected)
    expect(sentenceAt(pageIndex, start, read)).toEqual(expected);
  expect(
    sentenceAt(0, expected[0].start, (page) => (page === 0 ? pages[0]! : null)),
  ).toEqual([expected[0]]);
});

it("follows a sentence into the next column but stops at a new paragraph on another page", () => {
  const left = charsOf("This is the last line of");
  const right = charsOf("the first column. Methods").map((char) => ({
    ...char,
    rect: [char.rect[0] + 300, 700, char.rect[2] + 300, 708] as const,
  }));
  const pages = [[...left, ...right], charsOf("The results follow.")];
  const read = (page: number) => pages[page] ?? null;
  expect(sentenceAt(0, left.length, read)).toEqual(
    placeOf(pages, ["This is the last line of the first column."]),
  );
  expect(sentenceAt(0, pages[0]!.length - 1, read)).toEqual(
    placeOf(pages, ["Methods"]),
  );
});

it("keeps Chinese punctuation when the next page continues an unfinished sentence", () => {
  const pages = [
    charsOf("风停了。我们发现"),
    charsOf("湖水结冰了。雪融化了。"),
  ];
  expect(sentenceAt(1, 1, (page) => pages[page] ?? null)).toEqual(
    placeOf(pages, ["我们发现", "湖水结冰了。"]),
  );
});

function placeOf(
  pages: readonly (readonly StructuredChar[])[],
  words: readonly string[],
): PdfSpan {
  const [first, ...more] = words.map((part, pageIndex) => {
    const letters = part.replaceAll(" ", "");
    const start = lettersOf(pages[pageIndex]!).indexOf(letters);
    return { pageIndex, start, end: start + letters.length };
  });
  return [first!, ...more];
}

it.for([
  {
    what: "over a line end before a name",
    pages: [
      charsOf(
        "Lakes rest. Marsh et al. saw the",
        "Rhine delta in Fig. 3 at 3.5 m. Ice melts.",
      ),
    ],
    words: ["delta"],
    marked: ["Marsh et al. saw the Rhine delta in Fig. 3 at 3.5 m."],
  },
  {
    what: "from the sentence of its first word to that of its last one",
    pages: [charsOf("Ice melts. A river dries. A lake dries. Hills rest.")],
    words: ["river dries. A lake"],
    marked: ["A river dries. A lake dries."],
  },
  {
    what: "on each side of a page end",
    pages: [
      charsOf("Lakes rest. The delta grows where"),
      charsOf("the river leaves its sand. Ice melts."),
    ],
    words: ["grows where", "the river"],
    marked: ["The delta grows where", "the river leaves its sand."],
  },
  {
    what: "without the running head and the running foot",
    pages: [
      charsOf("River Studies 7¶", "leaves its sand where", "it meets¶", "12"),
    ],
    words: ["sand"],
    marked: ["leaves its sand where it meets"],
  },
  {
    what: "over the raised and lowered characters of a formula",
    pages: [
      charsOf(
        "Ice melts. The rate k¶",
        { text: "B¶", column: 21, rise: -3 },
        { text: "T of a lake grows. Hills rest.", column: 22, rise: 0 },
      ),
    ],
    words: ["rate"],
    marked: ["The rate kBT of a lake grows."],
  },
  {
    what: "not at all when the text around it is very long",
    pages: [charsOf(`See the river, ${"a hill, ".repeat(120)}the lake.`)],
    words: ["river"],
    marked: ["river"],
  },
])("widens a place to its sentence: $what", ({ pages, words, marked }) => {
  const passage = sentencesAround(placeOf(pages, words), (at) => pages[at]!);
  expect(
    passage.map(({ pageIndex, start, end }) =>
      lettersOf(pages[pageIndex]!.slice(start, end)),
    ),
  ).toEqual(marked.map((text) => text.replaceAll(" ", "")));
});
