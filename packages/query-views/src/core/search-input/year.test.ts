import { describe, expect, it } from "vitest";

import {
  cursorOf,
  cursorSpan,
  moveYear,
  quickSpans,
  spanText,
  typedYears,
  yearAxis,
  yearBars,
  yearTicks,
} from "./year.ts";

const yearsOf = (counts: Readonly<Record<number, number>>) =>
  Object.entries(counts).map(([year, papers]) => ({
    year: Number(year),
    papers,
  }));

const YEARS = yearsOf({ 1985: 1, 2018: 2, 2019: 3, 2023: 4 });

describe("typedYears", () => {
  const read = (typed: string) => {
    const { rows, hint, completes } = typedYears(typed, YEARS);
    return {
      rows: rows.map(
        ({ form, span, papers }) => `${form} ${spanText(span)} ${papers}`,
      ),
      hint,
      completes,
    };
  };

  it.each([
    ["19", ["century 1900..1999 1"], null, true],
    ["201", ["decade 2010..2019 5"], null, true],
    [
      "2019",
      ["year 2019 3", "from 2019.. 7", "until ..2019 6", "open 2019.. 7"],
      null,
      false,
    ],
    ["2019..", ["from 2019.. 7"], "last-year", false],
    ["2019..20", ["from 2019.. 7"], "four-digits", false],
    ["..2018", ["until ..2018 3"], null, false],
    ["2018..2023", ["between 2018..2023 9"], null, false],
    ["2023..2018", ["between 2018..2023 9"], null, true],
    ["2", [], "example", false],
    ["last", [], "example", false],
  ])("reads %s", (typed, ...[rows, hint, completes]) => {
    expect(read(typed)).toEqual({ rows, hint, completes });
  });
});

it("offers the decades when there are few, else the last years, and no span with no paper or with all papers", () => {
  const read = (counts: Readonly<Record<number, number>>) =>
    quickSpans(yearsOf(counts), 2024).map(
      ({ form, span, papers }) => `${form} ${spanText(span)} ${papers}`,
    );
  expect(read({ 2009: 1, 2015: 2, 2021: 3 })).toEqual([
    "decade 2020..2029 3",
    "decade 2010..2019 2",
    "decade 2000..2009 1",
  ]);
  expect(read({ 1971: 1, 1985: 1, 1996: 1, 2007: 1, 2017: 1 })).toEqual([
    "last-years 2015.. 1",
    "before ..1999 3",
  ]);
  expect(read({ 2021: 5 })).toEqual([]);
});

describe("the chart of years", () => {
  it("counts a paper with two years once in a bar that has both", () => {
    const years = [
      { year: 1600, papers: 1 },
      { year: 1601, papers: 3, earlier: [1600] },
      { year: 2020, papers: 4, earlier: [1601] },
    ];
    expect(
      yearBars(years, yearAxis(years)!).map(({ papers }) => papers),
    ).toEqual([3, 4]);
  });

  it("has no axis for one year, and ten years at least", () => {
    expect(yearAxis(yearsOf({ 2020: 4 }))).toBeNull();
    expect(yearAxis(yearsOf({ 2020: 4, 2022: 1 }))).toEqual({
      from: 2013,
      to: 2022,
    });
  });

  it("joins years in one bar when the axis is long", () => {
    const years = yearsOf({ 1600: 1, 1601: 3, 2020: 16 });
    const axis = yearAxis(years)!;
    expect(yearBars(years, axis)).toEqual([
      { span: { from: 1600, to: 1604 }, papers: 4, height: 0.5 },
      { span: { from: 2020, to: 2020 }, papers: 16, height: 1 },
    ]);
    expect(yearTicks(axis)).toEqual([1600, 1700, 1800, 1900, 2000]);
  });

  it("chooses a year or a span with the keys and stops at the ends", () => {
    const axis = { from: 2010, to: 2024 };
    const press = (
      span: ReturnType<typeof cursorSpan> | null,
      ...keys: string[]
    ) =>
      spanText(
        cursorSpan(
          keys.reduce(
            (cursor, name) => {
              const shiftKey = name.startsWith("Shift+");
              const key = name.replace("Shift+", "");
              return moveYear(cursor, { key, shiftKey }, axis) ?? cursor;
            },
            cursorOf(span, axis),
          ),
        ),
      );
    expect(press(null, "ArrowRight")).toBe("2024");
    expect(press(null, "ArrowLeft", "Shift+ArrowLeft")).toBe("2022..2023");
    expect(press({ from: 2012, to: null }, "Shift+PageDown")).toBe(
      "2012..2014",
    );
    expect(press(null, "Home", "Shift+End")).toBe("2010..2024");
    expect(
      moveYear(cursorOf(null, axis), { key: "a", shiftKey: false }, axis),
    ).toBeNull();
  });
});
