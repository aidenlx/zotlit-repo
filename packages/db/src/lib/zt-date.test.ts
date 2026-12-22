import { describe, expect, it } from "vitest";

import { formatItemDate, parseItemDate, parseOriginalDate } from "./zt-date.ts";

describe("parseItemDate", () => {
  it.each([null, undefined, ""])("returns null for %j", (raw) => {
    expect(parseItemDate(raw)).toBeNull();
  });

  it.each([
    {
      name: "a full date",
      raw: "2015-04-27 April 27, 2015",
      date: { kind: "date", year: 2015, month: 4, day: 27 },
      value: "2015-04-27",
      text: "2015-04-27",
    },
    {
      name: "a year and month",
      raw: "2013-01-00 January 2013",
      date: { kind: "yearMonth", year: 2013, month: 1, day: null },
      value: "2013-01",
      text: "2013-01",
    },
    {
      name: "a year",
      raw: "2014-00-00 2014",
      date: { kind: "year", year: 2014, month: null, day: null },
      value: undefined,
      text: "2014",
    },
    {
      name: "the day without a month that Zotero misreads",
      raw: "2003-00-01 01 2003",
      date: { kind: "year", year: 2003, month: null, day: null },
      value: undefined,
      text: "2003",
    },
    {
      name: "a day that the month does not have",
      raw: "2015-02-30 February 30, 2015",
      date: { kind: "yearMonth", year: 2015, month: 2, day: null },
      value: "2015-02",
      text: "2015-02",
    },
    {
      name: "text with Zotero's empty date before it",
      raw: "0000-00-00 submitted",
      date: { kind: "text", year: null, month: null, day: null },
      value: undefined,
      text: "submitted",
    },
    {
      name: "a month with no year",
      raw: "0000-12-00 December 19XX",
      date: { kind: "text", year: null, month: null, day: null },
      value: undefined,
      text: "December 19XX",
    },
    {
      name: "text that holds a year",
      raw: "circa 1850",
      date: { kind: "text", year: 1850, month: null, day: null },
      value: undefined,
      text: "circa 1850",
    },
  ])("reads $name", ({ raw, date, value, text }) => {
    const parsed = parseItemDate(raw);

    expect(parsed).toMatchObject({ ...date, raw });
    expect(parsed?.value?.toString()).toBe(value);
    expect(String(parsed)).toBe(text);
  });
});

describe("parseOriginalDate", () => {
  it.each([
    ["1850-03-00 March 1850", "1850-03"],
    ["March 1850", "1850-03"],
    ["1850", "1850"],
    ["1850-03-02", "1850-03-02"],
    ["c. 350 BCE", "c. 350 BCE"],
    ["forthcoming", "forthcoming"],
  ])("reads %j as Zotero 11 stores it", (raw, text) => {
    const parsed = parseOriginalDate(raw);

    expect(String(parsed)).toBe(text);
    expect(parsed?.raw).toBe(raw);
  });
});

describe("formatItemDate", () => {
  it("returns '' for null/undefined", () => {
    expect(formatItemDate(null)).toBe("");
    expect(formatItemDate(undefined)).toBe("");
  });
});
