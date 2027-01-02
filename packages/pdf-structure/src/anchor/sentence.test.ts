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

function picked(chars: StructuredChar[], word: string) {
  const index = lettersOf(chars).indexOf(word);
  const span = sentenceAt(0, index, (page) => (page === 0 ? chars : null));
  if (span === null || typeof span === "string") return span;
  const [{ start, end }] = span;
  return lettersOf(chars.slice(start, end));
}

it("keeps prose across a figure reference at a line break", () => {
  const chars = charsOf(
    "As shown in",
    "Figure 5(c), the run-",
    "ning time fell. Ice melts.",
  );
  expect(picked(chars, "shown")).toBe(
    "AsshowninFigure5(c),therun-ningtimefell.",
  );
});

it("ends a sentence after etc. or a variable but keeps an author's initials", () => {
  const chars = charsOf(
    "We tracked ice, snow, etc. A. Marsh measured R. Ice melts.",
  ).map((char) => (char.c === "R" ? { ...char, fontName: "Math" } : char));
  expect(picked(chars, "Marsh")).toBe("A.MarshmeasuredR.");
});

it("separates an interrupted column from figure labels and a caption", () => {
  const chars = charsOf(
    "The groups fall¶",
    "(a) (b) (c)¶",
    "Figure 1: Sites.¶",
    "into two categories.",
  );
  expect(picked(chars, "groups")).toBe("interrupted");
  expect(picked(chars, "categories")).toBe("interrupted");
});

it("starts the Chinese paragraph after its section heading", () => {
  expect(
    picked(charsOf("二、社区建设的现实困境¶", "从民办高校的实践看。"), "实践"),
  ).toBe("从民办高校的实践看。");
});

it("ends a list introduction before the first bullet", () => {
  const chars = charsOf("The conditions are:¶", "• Water freezes.");
  expect(picked(chars, "conditions")).toBe("Theconditionsare:");
  expect(picked(chars, "Water")).toBe("Waterfreezes.");
});

it("keeps an attached footnote number and its note out of unfinished prose", () => {
  const chars = charsOf(
    "The first case is express-¶",
    "14We thank the reviewers.¶",
    "9",
  );
  expect(picked(chars, "case")).toBe("Thefirstcaseisexpress-");
});

it("declines an unfinished definition that leads into a display", () => {
  expect(
    picked(charsOf("The heatmaps are¶", "H = max(a, b)"), "heatmaps"),
  ).toBe("formula");
});

it("declines a mathematical series split inside a spaced ellipsis", () => {
  expect(
    picked(
      charsOf("Consider the last arguments x, y, . . . , z."),
      "arguments",
    ),
  ).toBe("formula");
});

it("keeps prose between a display equation and numeric rows", () => {
  const chars = charsOf(
    "Figure 2. Annual rainfall patterns.",
    "velocity = v + u",
    "The rivers freeze in winter.¶",
    "λ 0.1 0.5 1.0",
    "AP 6 7 8",
  );
  expect(picked(chars, "rivers")).toBe("Theriversfreezeinwinter.");
});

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
