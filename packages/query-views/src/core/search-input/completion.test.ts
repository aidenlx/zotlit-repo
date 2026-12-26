import type { SearchValues } from "#worker/item-query/value-counts.ts";
import { describe, expect, it } from "vitest";

import { NO_PDF_TEXT } from "@zotlit/item-query";
import type { SearchIndexState } from "@zotlit/item-query";

import { caretPlace } from "./caret.ts";
import type { Completion, Step } from "./completion.ts";
import { isShown, keyStep, moved, NO_COMPLETION } from "./completion.ts";
import { hasUnfinishedValue, popupOf } from "./popup.ts";

const KEY_LABELS = {
  tag: "tag",
  author: "author",
  year: "year",
  type: "item type",
  collection: "collection",
  color: "color",
  cites: "引用",
  citedby: "被引用",
};

const CHOICES = {
  keyLabels: KEY_LABELS,
  typeLabel: (name: string) => (name === "bookSection" ? "Book Section" : name),
  colorLabel: (name: string) => name,
  colors: ["yellow", "red", "green", "blue", "purple"],
};

const collection = (path: string, papers: number) => ({
  path: path.split("/"),
  value: path.split("/").at(-1)!,
  papers,
});

const cited = {
  title: "The magical number seven",
  creators: {
    shortNames: ["Miller"],
    fullNames: ["George Miller"],
    etAl: false,
  },
  year: 1956,
};

const VALUES: { readonly [Key in SearchValues["key"]]: SearchValues } = {
  tag: {
    key: "tag",
    cut: false,
    values: [
      { value: "method", papers: 5 },
      { value: "working memory", papers: 3 },
      { value: "me", papers: 1 },
    ],
  },
  author: { key: "author", cut: false, values: [] },
  year: {
    key: "year",
    thisYear: 2024,
    years: [
      { year: 1985, papers: 1 },
      { year: 2019, papers: 3 },
      { year: 2023, papers: 4 },
    ],
  },
  type: { key: "type", values: [{ value: "bookSection", papers: 2 }] },
  collection: {
    key: "collection",
    collections: [
      collection("Thesis", 5),
      collection("Thesis/Chapter 2", 3),
      collection("Thesis/Chapter 2/Memory", 2),
      collection("Thesis/Empty", 0),
      collection('White "papers"', 1),
      collection('White "papers"/Reports', 1),
      collection('Young "papers"', 1),
    ],
  },
  color: {
    key: "color",
    values: [
      { value: "yellow", papers: 3 },
      { value: "blue", papers: 1 },
      { value: "purple", papers: 1 },
    ],
  },
  cites: {
    key: "cites",
    cut: false,
    state: { _tag: "Ready", updating: false },
    values: [
      {
        ...cited,
        value: "millerMagicalNumberSeven1956",
        citationKey: "millerMagicalNumberSeven1956",
        papers: 4,
      },
      {
        ...cited,
        title: "",
        creators: null,
        year: null,
        value: "AB12CD34",
        citationKey: null,
        papers: 9,
      },
    ],
  },
  citedby: {
    key: "citedby",
    cut: false,
    state: { _tag: "Ready", updating: false },
    values: [],
  },
};

/** Types the text, then presses the keys as the field does, and gives the text with `|` at the caret. A key that the popup does not take gives "(key)". */
function press(marked: string, ...keys: string[]) {
  let text = marked.replace("|", "");
  let caret = marked.indexOf("|");
  let completion = moved(NO_COMPLETION, text, caret);
  const left: string[] = [];
  for (const name of keys) {
    const { place } = completion;
    const popup =
      completion.shows === "open"
        ? popupOf(
            {
              text,
              place,
              values: place._tag === "Value" ? VALUES[place.key] : null,
              answered: true,
            },
            CHOICES,
            completion,
          )
        : null;
    const step: Step | null =
      popup &&
      keyStep(popup, completion, {
        key: name.replace("Shift+", ""),
        shiftKey: name.startsWith("Shift+"),
      });
    if (step === null) {
      left.push(`(${name})`);
      continue;
    }
    if (step.change) {
      const { from, to, insert } = step.change;
      text = text.slice(0, from) + insert + text.slice(to);
      ({ caret } = step.change);
      completion = moved(completion, text, caret);
    }
    completion = { ...completion, ...step.keep };
  }
  return [`${text.slice(0, caret)}|${text.slice(caret)}`, ...left].join(" ");
}

describe("the keys of the popup", () => {
  it.each([
    ["a blank field starts with the first key", "|", ["Enter"], "tag:|"],
    [
      "the row that leaves out",
      "|",
      [...Array<string>(8).fill("ArrowDown"), "Enter"],
      "-|",
    ],
    [
      "a word that starts a key",
      "co|",
      ["ArrowDown", "ArrowDown", "Enter"],
      "color:|",
    ],
    [
      "Tab takes no key before the person goes there",
      "co|",
      ["Tab"],
      "co| (Tab)",
    ],
    [
      "Enter after words is of the results",
      "memory|",
      ["Enter"],
      "memory| (Enter)",
    ],
    [
      "Enter after a year is of the results",
      "year:2019|",
      ["Enter"],
      "year:2019| (Enter)",
    ],
    ["a list takes its best fit", "tag:met|", ["Enter"], "tag:method |"],
    [
      "a whole value comes before one that it starts",
      "tag:me|",
      ["Enter"],
      "tag:me |",
    ],
    [
      "a value with a space",
      "tag:|",
      ["ArrowDown", "Tab"],
      'tag:"working memory" |',
    ],
    [
      "an item type has the name that the person reads",
      "type:|",
      ["Enter"],
      'type:"Book Section" |',
    ],
    [
      "a list of types keeps the others",
      "type:book,sec|",
      ["Enter"],
      'type:"book,Book Section" |',
    ],
    [
      "a paper that the person finds by its title has its citation key in the text",
      'cites:"magical num|"',
      ["Enter"],
      "cites:millerMagicalNumberSeven1956 |",
    ],
    [
      "a paper that the person finds by its author has its citation key in the text",
      "cites:miller|",
      ["Enter"],
      "cites:millerMagicalNumberSeven1956 |",
    ],
    [
      "a paper with no citation key has its item key in the text",
      "cites:|",
      ["Enter"],
      "cites:AB12CD34 |",
    ],
    [
      "Escape closes the popup and leaves the text",
      "tag:met|",
      ["Escape", "Enter"],
      "tag:met| (Enter)",
    ],
    [
      "the arrows of the text stay with the text",
      "tag:met|",
      ["ArrowLeft", "ArrowUp"],
      "tag:met| (ArrowLeft) (ArrowUp)",
    ],
    [
      "Space chooses several colors, Enter ends",
      "color:|",
      ["ArrowDown", " ", "ArrowRight", " ", "Enter"],
      "color:yellow,blue |",
    ],
    [
      "Space takes a color back",
      "color:yellow|",
      ["ArrowDown", " "],
      "color:|",
    ],
    [
      "Space before the person goes to a color is text",
      "color:|",
      [" "],
      "color:| ( )",
    ],
    [
      "the tree opens and closes",
      "collection:|",
      ["ArrowDown", "ArrowDown", "ArrowRight", "ArrowRight", "Enter"],
      "collection:Memory |",
    ],
    [
      "a collection that the search text cannot name only opens and closes, and one with no paper is not in the tree",
      "collection:|",
      [
        ...Array<string>(3).fill("ArrowDown"),
        "Enter",
        "Enter",
        ...Array<string>(3).fill("ArrowDown"),
        "Enter",
      ],
      "collection:Reports |",
    ],
    [
      "the tree goes back to a parent",
      "collection:|",
      ["ArrowDown", "ArrowDown", "ArrowLeft", "Enter"],
      "collection:Thesis |",
    ],
    [
      "the chart chooses a year",
      "year:|",
      ["ArrowDown", "ArrowLeft", "Enter"],
      "year:2022 |",
    ],
    [
      "the chart chooses a span",
      "year:|",
      ["ArrowDown", "ArrowLeft", "Shift+PageDown"],
      "year:2012..2022|",
    ],
    [
      "a quick span",
      "year:|",
      ["ArrowDown", "ArrowDown", "ArrowRight", "Enter"],
      "year:2010..2019 |",
    ],
    [
      "a typed year goes on to a span",
      "year:2019|",
      ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "Enter"],
      "year:2019..|",
    ],
    ["a decade from three digits", "year:201|", ["Enter"], "year:2010..2019 |"],
    [
      "a span typed backwards",
      "year:2023..2019|",
      ["Enter"],
      "year:2019..2023 |",
    ],
  ])("%s", (...[, text, keys, expected]) => {
    expect(press(text, ...keys)).toBe(expected);
  });
});

it("has an unfinished value only while a value that fits can come", () => {
  const unfinished = (text: string, answered = true) => {
    const place = caretPlace(text, text.length);
    const values =
      answered && place._tag === "Value" ? VALUES[place.key] : null;
    const popup = popupOf(
      { text, place, values, answered },
      CHOICES,
      NO_COMPLETION,
    );
    return popup !== null && hasUnfinishedValue(popup);
  };
  expect({
    "a key": unfinished("co"),
    "values not read yet": unfinished("color:zzz", false),
    "the start of a tag": unfinished("tag:me"),
    "no tag": unfinished("tag:zzz"),
    "the start of a color": unfinished("color:ye"),
    "no color": unfinished("color:zzz"),
    "a color with no paper": unfinished("color:gre"),
    "a whole color": unfinished("color:yellow"),
    "a whole color with no paper": unfinished("color:green"),
    "the next color of a list": unfinished("color:yellow,"),
    "the start of a year": unfinished("year:201"),
    "the first digit of a year": unfinished("year:2"),
    "the first digit of the last year": unfinished("year:..2"),
    "a digit that no year starts with": unfinished("year:3"),
    "the start of a year with no paper": unfinished("year:18"),
    "the start of a span": unfinished("year:2019.."),
    "a whole span": unfinished("year:1990..2000"),
    "no year": unfinished("year:abc"),
  }).toEqual({
    "a key": false,
    "values not read yet": true,
    "the start of a tag": true,
    "no tag": false,
    "the start of a color": true,
    "no color": false,
    "a color with no paper": false,
    "a whole color": true,
    "a whole color with no paper": false,
    "the next color of a list": true,
    "the start of a year": true,
    "the first digit of a year": true,
    "the first digit of the last year": true,
    "a digit that no year starts with": false,
    "the start of a year with no paper": false,
    "the start of a span": true,
    "a whole span": false,
    "no year": false,
  });
});

it("says why the list of papers is empty while ZotLit has no text of the PDFs", () => {
  const body = (state: SearchIndexState, answered: boolean) => {
    const { text, place } = moved(NO_COMPLETION, "cites:", 6);
    return popupOf(
      {
        text,
        place,
        values: { key: "cites", values: [], cut: false, state },
        answered,
      },
      CHOICES,
      NO_COMPLETION,
    )!.body;
  };
  expect([
    body({ _tag: "Ready", updating: false }, true),
    body({ _tag: "Ready", updating: false }, false),
    body({ _tag: "Ready", updating: true }, false),
    body(NO_PDF_TEXT, false),
  ]).toEqual([
    { _tag: "Nothing" },
    { _tag: "Reading" },
    { _tag: "UnreadPdfs", why: "reading" },
    { _tag: "UnreadPdfs", why: "no-text" },
  ]);
});

describe("the highlight on a tag when the rows change", () => {
  const popupAt = (completion: Completion, values: readonly string[]) =>
    popupOf(
      {
        text: completion.text,
        place: completion.place,
        values: {
          key: "tag",
          cut: true,
          values: values.map((value, at) => ({ value, papers: 9 - at })),
        },
        answered: true,
      },
      CHOICES,
      completion,
    )!;
  const keyOn = (
    completion: Completion,
    values: readonly string[],
    key: string,
  ) =>
    keyStep(popupAt(completion, values), completion, { key, shiftKey: false })!;
  const typed = moved(NO_COMPLETION, "tag:a", 5);
  const reached = {
    ...typed,
    ...keyOn(typed, ["a1", "a12", "a3"], "ArrowDown").keep,
  };

  it("stays on the value that a later answer moves", () => {
    const { change } = keyOn(reached, ["a7", "a1", "a3", "a12"], "Enter");
    expect(change?.insert).toBe("a12 ");
  });

  it("writes nothing when a later answer has no such value, and starts again at the first row", () => {
    const { change, keep } = keyOn(reached, ["a7", "a1"], "Enter");
    const next = keyOn({ ...reached, ...keep }, ["a7", "a1"], "Enter");
    expect([change, next.change?.insert]).toEqual([null, "a7 "]);
  });

  it("goes to the best fit when the person types on", () => {
    const more = moved(reached, "tag:a1", 6);
    const { change } = keyOn(more, ["a12", "a1"], "Enter");
    expect(change?.insert).toBe("a1 ");
  });
});

it("waits with the list of keys after a space, and holds a closed popup until the caret goes to another place", () => {
  const { shows: gap } = moved(NO_COMPLETION, "memory ", 7);
  const closed = {
    ...moved(NO_COMPLETION, "tag:m", 5),
    shows: "closed",
  } as const;
  expect({
    gap,
    word: moved(moved(NO_COMPLETION, "memory ", 7), "memory t", 8).shows,
    "same value": moved(closed, "tag:me", 6).shows,
    "next value": moved(closed, "tag:m tag:", 10).shows,
  }).toEqual({
    gap: "soon",
    word: "open",
    "same value": "closed",
    "next value": "open",
  });
});

it.each([
  { text: "", lineBelow: false, shown: true },
  { text: "", lineBelow: true, shown: false },
  { text: "ta", lineBelow: true, shown: true },
])(
  "shows ($shown) the list of keys for the text '$text' above a line ($lineBelow)",
  ({ text, lineBelow, shown }) => {
    const completion = moved(NO_COMPLETION, text, text.length);
    expect(isShown(completion, { focused: true, lineBelow })).toBe(shown);
  },
);
