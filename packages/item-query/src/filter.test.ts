import { describe, expect, it } from "vitest";

import type { HydratedItem } from "@zotlit/db/item-query";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";

import { TEST_NOW } from "./__fixtures__/test-helpers.ts";
import { codeOfFault } from "./diagnose.ts";
import type { QueryItem } from "./fields.ts";
import { evaluate, matches } from "./filter-evaluate.ts";
import type { FilterPlan, FilterProblem } from "./filter-plan.ts";
import { hasBareForm, planFilter } from "./filter-plan.ts";
import type { FilterValue } from "./filter-values.ts";
import type { QueryClock } from "./query-clock.ts";
import { ITEMS } from "./query-items.ts";

interface ItemSpec {
  key?: string;
  itemType?: string;
  fields?: Record<string, string>;
  custom?: Record<string, string>;
  creators?: HydratedItem["creators"];
  tags?: readonly string[];
  collections?: readonly (readonly string[])[];
  attachments?: readonly string[];
  dateAdded?: string;
}

function item(spec: ItemSpec = {}): QueryItem {
  const epochMilliseconds = (iso: string) =>
    Temporal.Instant.from(iso).epochMilliseconds;
  const instant = epochMilliseconds("2020-01-01T00:00:00Z");
  const parent: QueryItem = {
    groupID: null,
    scan: {
      itemID: 1,
      key: spec.key ?? "ABCD2345",
      itemType: spec.itemType ?? "journalArticle",
      dateAdded: spec.dateAdded ? epochMilliseconds(spec.dateAdded) : instant,
      dateModified: instant,
    },
    hydrated: {
      fields: new Map(Object.entries(spec.fields ?? {})),
      custom: new Map(Object.entries(spec.custom ?? {})),
      creators: spec.creators ?? [],
      tags: (spec.tags ?? []).map((name) => ({ name, type: 0 })),
      collections: spec.collections ?? [],
    },
    customFieldNames: Object.keys(spec.custom ?? {}),
  };
  return {
    ...parent,
    attachments: (spec.attachments ?? []).map((key) => ({
      scan: {
        ...parent.scan,
        itemID: 2,
        key,
        itemType: "attachment",
        lastRead: null,
        libraryID: 1,
        parent: parent.scan,
      },
      parent,
      groupID: null,
      attachment: {},
      file: { path: null, exists: false },
    })),
  };
}

const ARTICLE = item({
  key: "ART2FULL",
  fields: {
    title: "Ecology of Éclairs",
    volume: "12",
    pages: "abc",
    shortTitle: "",
  },
  custom: { mood: "calm", "review.status": "done" },
  creators: [
    {
      firstName: "Ada",
      lastName: "Lovelace",
      fieldMode: 0,
      creatorType: "author",
      primary: true,
    },
    {
      firstName: "",
      lastName: "World Health Organization",
      fieldMode: 1,
      creatorType: "author",
      primary: true,
    },
    {
      firstName: "Ada",
      lastName: "Lovelace",
      fieldMode: 0,
      creatorType: "editor",
      primary: false,
    },
  ],
  tags: ["to-read", "To-Read", "methods"],
  collections: [
    ["Thesis", "Methods"],
    ["Course", "Methods"],
  ],
  attachments: ["PDF2LIVE"],
});

function plan(expression: string): FilterPlan {
  const planned = planFilter(expression);
  if ("kind" in planned) {
    throw new Error(`${expression}: ${codeOfFault(planned, ITEMS)}`);
  }
  return planned;
}

function problem(expression: string): FilterProblem {
  const planned = planFilter(expression);
  if (!("kind" in planned)) throw new Error(`${expression} is valid.`);
  return planned;
}

const CLOCK: QueryClock = {
  now: Temporal.Instant.from(TEST_NOW),
  timeZone: "UTC",
};

const valueOf = (
  expression: string,
  of: QueryItem = ARTICLE,
  clock: QueryClock = CLOCK,
): FilterValue => evaluate(plan(expression).root, of, clock);

const error = (code: string) =>
  objectContaining({
    type: "error",
    fault: objectContaining({ code }),
  }) as FilterValue;

function vectors(
  cases: readonly (readonly [string, FilterValue])[],
  clock: QueryClock = CLOCK,
): void {
  it.each(cases)("%s gives %j", (expression, expected) => {
    expect(valueOf(expression, ARTICLE, clock)).toEqual(expected);
  });
}

describe("literals and field values", () => {
  vectors([
    ["null", null],
    ["true", true],
    ["1.5", 1.5],
    ['"a\\"b"', 'a"b'],
    ['[1, "a", null]', [1, "a", null]],
    ["(1)", 1],
    ["title", "Ecology of Éclairs"],
    ["volume", "12"],
    ["publisher", null],
    ["itemType", "journalArticle"],
    ["key", "ART2FULL"],
    ["attachments.length", 1],
    ["attachments.isEmpty()", false],
    ["attachments.unique().length", 1],
    ["attachments.reverse()[0].key", "PDF2LIVE"],
    ["attachments.reduce(acc, 0)", 0],
    ["creators", ["Ada Lovelace", "World Health Organization", "Ada Lovelace"]],
    ["tags", ["methods", "to-read", "To-Read"]],
    ["collections", ["Course/Methods", "Thesis/Methods"]],
    ['custom["review.status"]', "done"],
    ["custom.mood", "calm"],
    ["mood", "calm"],
    ['custom["absent"]', null],
  ]);

  it("gives an Item without relations empty lists and no Attachment", () => {
    const bare = item();

    expect(valueOf("creators", bare)).toEqual([]);
    expect(valueOf("tags", bare)).toEqual([]);
    expect(valueOf("collections", bare)).toEqual([]);
    expect(valueOf("attachments", bare)).toEqual([]);
  });
});

describe("equality", () => {
  vectors([
    ['title == "Ecology of Éclairs"', true],
    ['title == "ecology of éclairs"', false],
    ['title != "ecology of éclairs"', true],
    ['1 == "1"', false],
    ['volume == "12"', true],
    ["volume == 12", false],
    ["true == 1", false],
    ['"" == null', false],
    ["0 == false", false],
    ["0 == null", false],
    ["[] == null", false],
    ["null == null", true],
    ["publisher == null", true],
    ["publisher != null", false],
    ['publisher != "x"', true],
    ["title != null", true],
    ['["a", "b"] == ["a", "b"]', true],
    ['["a", "b"] == ["b", "a"]', false],
    ['["a"] == "a"', false],
    ['["a"] == ["a", "a"]', false],
    ["[] == []", true],
    ["[[1], null] == [[1], null]", true],
    ['tags == ["methods", "to-read", "To-Read"]', true],
  ]);

  it("does not normalize Unicode: NFC and NFD forms of one text differ", () => {
    const nfc = "Éclair";
    const nfd = "Éclair";
    const stored = item({ fields: { title: nfd }, tags: [nfd] });

    expect(valueOf(`title == "${nfd}"`, stored)).toBe(true);
    expect(valueOf(`title == "${nfc}"`, stored)).toBe(false);
    expect(valueOf(`tags.contains("${nfc}")`, stored)).toBe(false);
    expect(valueOf(`title.startsWith("${nfc}")`, stored)).toBe(false);
    expect(valueOf(`title.contains("clair")`, stored)).toBe(true);
  });
});

describe("ordered comparison", () => {
  vectors([
    ["1 < 2", true],
    ["2 <= 2", true],
    ["3 > 4", false],
    ["4 >= 5", false],
    ['"10" < "9"', true],
    ['"apple" < "Zebra"', true],
    ['"eclair" < "Éclair"', true],
    ['"Éclair" < "Zebra"', true],
    ['"a" >= "a"', true],
    ['1 < "2"', error("wrong-operand-type")],
    ["volume > 3", error("wrong-operand-type")],
    ["true > false", error("wrong-operand-type")],
    ["[1] < [2]", error("wrong-operand-type")],
    ["null < 1", null],
    ['publisher >= "a"', null],
    ["1 <= null", null],
    ["null <= null", null],
  ]);
});

describe("logic and truthiness", () => {
  vectors([
    ["true && true", true],
    ["true && false", false],
    ["false || true", true],
    ["false || false", false],
    ["null || false", false],
    ["null && true", false],
    ['"" || 0', false],
    ["[] || false", false],
    ['"a" && 1', true],
    ["[null] && true", true],
    ["!true", false],
    ['!""', true],
    ["![]", true],
    ['!"a"', false],
    ["!0", true],
    ["!null", true],
    ["!publisher", true],
    ['!(publisher > "a")', true],
    ["!attachments", false],
    ["false && (1 / 0) > 0", false],
  ]);

  it("treats a null filter value as no match", () => {
    expect(matches(plan('publisher > "a"').root, ARTICLE, CLOCK)).toBe(false);
    expect(matches(plan("!publisher").root, ARTICLE, CLOCK)).toBe(true);
    expect(matches(plan("title").root, ARTICLE, CLOCK)).toBe(true);
    expect(matches(plan("shortTitle").root, ARTICLE, CLOCK)).toBe(false);
  });
});

describe("arithmetic", () => {
  vectors([
    ["1 + 2", 3],
    ["5 - 7", -2],
    ["3 * 4", 12],
    ["7 / 2", 3.5],
    ["7 % 4", 3],
    ["-(2 + 3)", -5],
    ["1 + 2 * 3", 7],
    ['"a" + "b"', "ab"],
    ['"a" + 1', "a1"],
    ['1 + "a"', "1a"],
    ['"a" + null', "a"],
    ['title + " (" + volume + ")"', "Ecology of Éclairs (12)"],
    ["[1] + [2, 3]", [1, 2, 3]],
    ["1 + null", null],
    ["null - 1", null],
    ["null * null", null],
    ["publisher + 1", null],
    ["-null", null],
    ["[true][0] + 1", error("wrong-operand-type")],
    ['[1][0] - "a"', error("wrong-operand-type")],
    ['-["a"][0]', error("wrong-operand-type")],
    ["1 / 0", error("not-finite")],
    ["0 / 0", error("not-finite")],
    ["1 % 0", error("not-finite")],
  ]);
});

describe("Error Values", () => {
  vectors([
    ['number("abc")', error("unparseable-text")],
    ['number("abc").isType("error")', true],
    ['number("abc").isType("number")', false],
    ['number("abc").isType("any")', true],
    ['number("abc").isTruthy()', false],
    [
      'number("abc").toString()',
      'Error: number() cannot read "abc" as a number.',
    ],
    [
      "title.isType(title).toString()",
      'Error: Argument 1 of isType is "Ecology of Éclairs", outside the values that isType takes.',
    ],
    ['(1).isType("error")', false],
    ['publisher.isType("error")', false],
    ['number("abc") && true', false],
    ['number("abc") || false', false],
    ['true && number("abc")', false],
    ['!number("abc")', true],
    ['if(number("abc"), "yes", "no")', "no"],
    ['["1", "x", "2"].filter(number(value) > 0)', ["1", "2"]],
    ['number("abc") == number("abc")', false],
    ['number("abc") != number("abc")', true],
    ['number("abc") == null', false],
    ['number("abc") != null', true],
    ['[number("abc")].map(value == value)', [false]],
    ['[number("abc"), number("abc")].unique().length', 2],
    ['number("abc") + 1', error("unparseable-text")],
    ['1 - number("abc")', error("unparseable-text")],
    ['"a" + number("abc")', error("unparseable-text")],
    ['number("abc") + "a"', error("unparseable-text")],
    ['-number("abc")', error("unparseable-text")],
    ['number("abc") < 1', error("unparseable-text")],
    ['date("x") >= today()', error("unparseable-text")],
    ['number("abc").round()', error("unparseable-text")],
    ['date("x").year', error("unparseable-text")],
    ['date("x").format("YYYY")', error("unparseable-text")],
    ['title.contains(if(true, date("x"), "a"))', error("unparseable-text")],
    ['title.slice(number("abc"))', error("unparseable-text")],
    ['tags[number("abc")]', error("unparseable-text")],
    ['number("abc").isEmpty()', error("unparseable-text")],
    ['if(true, number("abc"), 1)', error("unparseable-text")],
    ['min(1, number("abc"))', error("unparseable-text")],
    ['max(number("abc"), 2)', error("unparseable-text")],
    ['list(number("abc"))', error("unparseable-text")],
    ['number(number("abc"))', error("unparseable-text")],
    ['["1", "x"].map(number(value))', [1, error("unparseable-text")]],
    ['["1", "x"].reduce(acc + number(value), 0)', error("unparseable-text")],
    ['[1].reduce(value, number("bad"))', error("unparseable-text")],
    ['[].reduce(acc, number("bad"))', error("unparseable-text")],
    ['if(true, date("x"), tags).filter(value)', error("unparseable-text")],
    ['[number("abc")].length', 1],
    ['[number("abc")].isTruthy()', true],
    ["publisher.lower()", null],
    ["title.contains(publisher)", null],
    ["tags[9] * 2", null],
    ['date("2020").month', null],
    ["tags[9]", null],
    ['[null, number("abc"), 1].sort()', [1, error("unparseable-text"), null]],
  ]);

  it("excludes the Item when the filter gives an Error Value", () => {
    expect(matches(plan('number("abc")').root, ARTICLE, CLOCK)).toBe(false);
    expect(matches(plan('date > "2019"').root, ARTICLE, CLOCK)).toBe(false);
    expect(matches(plan("number(pages) != null").root, ARTICLE, CLOCK)).toBe(
      true,
    );
  });
});

describe("if", () => {
  vectors([
    ['if(true, "a", "b")', "a"],
    ['if(false, "a", "b")', "b"],
    ['if(false, "a")', null],
    ['if(null, "a", "b")', "b"],
    ['if(publisher, publisher, "none")', "none"],
    ['if(title, title.lower(), "none")', "ecology of éclairs"],
    ["if(true, 1, 1 / 0)", 1],
    ['if(tags.contains("methods"), volume, pages)', "12"],
  ]);
});

describe("global functions", () => {
  vectors([
    ["number(3)", 3],
    ['number("12")', 12],
    ['number("3.5 pages")', 3.5],
    ["number(volume)", 12],
    ["number(volume) > 3", true],
    ["number(true)", 1],
    ["number(false)", 0],
    ['number("abc")', error("unparseable-text")],
    ["number(pages)", error("unparseable-text")],
    ["number(pages) > 3", error("unparseable-text")],
    ["number(null)", null],
    ["number(publisher)", null],
    ["number([1])", error("wrong-argument-type")],
    ['number("")', null],
    ['number("  ")', null],
    ['date("")', null],
    ['date(" ")', null],
    ['duration("")', null],
    ['duration("  ")', null],
    ["min(3, 1, 2)", 1],
    ["max(3, 1, 2)", 3],
    ["min(5)", 5],
    ["max(number(volume), 20)", 20],
    ["min(1, null)", 1],
    ["max(number(pages), 1)", error("unparseable-text")],
    ["min(null, 4, 2)", 2],
    ["min()", null],
    ["max(null)", null],
    ["max(number(pages))", error("unparseable-text")],
    ['number(date("2020-01-15T10:30:00Z"))', 1_579_084_200_000],
    ['number(date("2020-01-15"))', 1_579_046_400_000],
    ["number(dateAdded)", 1_577_836_800_000],
    ["date(dateAdded) == dateAdded", true],
    ['date(date("2020-01")).toString()', "2020-01"],
    ["date(publisher)", null],
    ["list(tags)", ["methods", "to-read", "To-Read"]],
    ['list(["a"])', ["a"]],
    ["list([])", []],
    ["list(null)", []],
    ["list(publisher)", []],
    ["list(title)", ["Ecology of Éclairs"]],
    ["list(1)", [1]],
    ["list(false)", [false]],
    ["list(mood).length", 1],
    ['list(mood).contains("calm")', true],
    ['list(publisher).contains("calm")', false],
    ["list(publisher).isEmpty()", true],
    ["list(today())[0] == today()", true],
  ]);
});

describe("methods of every value", () => {
  vectors([
    ["title.toString()", "Ecology of Éclairs"],
    ["(12).toString()", "12"],
    ["true.toString()", "true"],
    ["null.toString()", "null"],
    ["publisher.toString()", "null"],
    ['["a", 1, null].toString()', "a, 1, null"],
    ['title.isType("string")', true],
    ['title.isType("number")', false],
    ['title.isType("any")', true],
    ['(1).isType("number")', true],
    ['true.isType("boolean")', true],
    ['tags.isType("list")', true],
    ['publisher.isType("null")', true],
    ['publisher.isType("string")', false],
    ['publisher.isType("any")', true],
    ["title.isType(publisher)", null],
    ["title.isType(title)", error("argument-out-of-range")],
    ["title.isTruthy()", true],
    ["shortTitle.isTruthy()", false],
    ["publisher.isTruthy()", false],
    ["null.isTruthy()", false],
    ["false.isTruthy()", false],
    ["(0).isTruthy()", false],
    ["(1).isTruthy()", true],
    ["[].isTruthy()", false],
    ["[null].isTruthy()", true],
    ["tags.isTruthy()", true],
    ["attachments.isTruthy()", true],
    ["today().isTruthy()", true],
    ['duration("0d").isTruthy()', false],
    ['duration("1d").isTruthy()', true],
    ['(publisher > "a").isTruthy()', false],
  ]);
});

describe("string methods", () => {
  vectors([
    ['title.contains("Ecology")', true],
    ['title.contains("ecology")', false],
    ['title.icontains("ecology")', true],
    ['title.icontains("éclairs")', true],
    ['title.icontains("ÉCLAIRS")', true],
    ['title.icontains("eclairs")', true],
    ['"Łódź".icontains("LODZ")', true],
    ['"Straße".icontains("strasse")', true],
    ['"１２３".icontains("2")', true],
    ['"气候变化".icontains("气候")', true],
    ['title.icontains("")', true],
    ['publisher.icontains("ecology")', null],
    ["title.icontains([1][0])", error("wrong-argument-type")],
    ['"a".repeat(300).contains("a".repeat(256))', true],
    [
      '"a".repeat(300).contains("a".repeat(257))',
      error("argument-out-of-range"),
    ],
    ['"a".repeat(300).icontains("A".repeat(256))', true],
    ['title.icontains("ß".repeat(129))', error("argument-out-of-range")],
    ['title.containsAny("x", "a".repeat(257))', error("argument-out-of-range")],
    ['title.containsAll("a".repeat(257))', error("argument-out-of-range")],
    ['title.replace("a".repeat(257), "")', error("argument-out-of-range")],
    ['title.replace("o", "a".repeat(257)).length', 786],
    ['title.split("a".repeat(257))', error("argument-out-of-range")],
    ['creators.named("a ".repeat(129))', error("argument-out-of-range")],
    [`("a" + "\u{301}".repeat(61)).fold()`, "a"],
    [`("a" + "\u{301}".repeat(61)).icontains("A")`, true],
    [`("a" + "\u{301}".repeat(61)) < "b"`, true],
    ['title.lower().contains("ecology")', true],
    ['title.contains("Éclairs")', true],
    ['title.contains("Eclairs")', false],
    ['title.contains("")', true],
    ['title.startsWith("Ecology")', true],
    ['title.startsWith("ecology")', false],
    ['title.endsWith("Éclairs")', true],
    ['title.endsWith("éclairs")', false],
    ['title.containsAny("zzz", "of")', true],
    ['title.containsAny("zzz", "OF")', false],
    ["title.containsAny()", false],
    ['title.containsAll("Ecology", "of")', true],
    ['title.containsAll("Ecology", "zzz")', false],
    ["title.containsAll()", true],
    ["title.lower()", "ecology of éclairs"],
    ["title.fold()", "ecology of eclairs"],
    ['title.fold().contains("eclairs")', true],
    ['title.fold().contains("ÉCLAIRS".fold())', true],
    ['title.contains("eclairs".fold())', false],
    ["publisher.fold()", null],
    ["title.isEmpty()", false],
    ["shortTitle.isEmpty()", true],
    ['"".isEmpty()', true],
    ["title.length", 18],
    ['"".length', 0],
    ['"🧪".length', 2],
    ["title[0]", "E"],
    ["title[-1]", "s"],
    ["title[99]", null],
    ['publisher.contains("a")', null],
    ["publisher.lower()", null],
    ["publisher.length", null],
    ["publisher.isEmpty()", true],
    ["publisher[0]", null],
    ["title.contains(publisher)", null],
    ["title.startsWith(null)", null],
    ['title.containsAny("of", publisher)', null],
  ]);

  it.each([
    ["İstanbul", 'title.lower() == "i̇stanbul"', true],
    ["İstanbul", 'title.lower() == "istanbul"', false],
    ["K 50", 'title.contains("K")', false],
    ["K 50", 'title.lower().startsWith("k")', true],
    ["50%_off \\ x", 'title.contains("%_")', true],
    ["50%_off \\ x", 'title.contains("5_%")', false],
    ["50%_off \\ x", 'title.contains("\\\\")', true],
    ["50 off", 'title.contains("%")', false],
    ["a 🧪 b", 'title.contains("🧪")', true],
    ["a 🧪 b", "title.length", 6],
    ["Łódź", 'title.fold() == "lodz"', true],
    ["Straße", 'title.fold() == "strasse"', true],
    ["Hans Müller", 'title.fold().contains("muller")', true],
    ["Hans Muller", 'title.fold().contains("Müller".fold())', true],
  ])("on the title %j, %s gives %j", (title, expression, expected) => {
    expect(valueOf(expression, item({ fields: { title } }))).toEqual(expected);
  });
});

describe("text helpers", () => {
  vectors([
    ['"  a b  ".trim()', "a b"],
    ["title.trim()", "Ecology of Éclairs"],
    ['"\\t\\n x \\n".trim()', "x"],
    ["publisher.trim()", null],
    ['"hello wORLD".title()', "Hello WORLD"],
    ['"  two  spaces ".title()', "  Two  Spaces "],
    ['"a\\tb\\nc".title()', "A\tB\nC"],
    ['"éclair ßtraße 🧪x".title()', "Éclair SStraße 🧪x"],
    ['"pre-print of-things".title()', "Pre-print Of-things"],
    ['"(hello) world".title()', "(hello) World"],
    ['"".title()', ""],
    ["title.title()", "Ecology Of Éclairs"],
    ["publisher.title()", null],
    ['"-".repeat(3)', "---"],
    ['"ab".repeat(0)', ""],
    ['"ab".repeat(1)', "ab"],
    ['"ab".repeat(-1)', error("argument-out-of-range")],
    ['"ab".repeat(1.5)', error("argument-out-of-range")],
    ['"ab".repeat(10000).length', 20_000],
    ['"ab".repeat(10001)', error("argument-out-of-range")],
    ["title[0].repeat(10000).repeat(100).length", 1_000_000],
    ["title[0].repeat(10000).repeat(101)", error("argument-out-of-range")],
    ['"ab".repeat(null)', null],
    ['(title[0].repeat(10000).repeat(100) + "").length', 1_000_000],
    [
      'title[0].repeat(10000).repeat(100) + "b"',
      error("argument-out-of-range"),
    ],
    [
      '"b" + title[0].repeat(10000).repeat(100)',
      error("argument-out-of-range"),
    ],
    ['title[0].repeat(10000).repeat(50).replace("E", "EE").length', 1_000_000],
    [
      'title[0].repeat(10000).repeat(50).replace("E", "EEE")',
      error("argument-out-of-range"),
    ],
    [
      '"a".repeat(1000).replace("", "a".repeat(1000))',
      error("argument-out-of-range"),
    ],
    ['title[0].repeat(10000).repeat(50).replace(/E/g, "EE").length', 1_000_000],
    [
      'title[0].repeat(10000).repeat(50).replace(/E/g, "EEE")',
      error("argument-out-of-range"),
    ],
    [
      'title[0].repeat(10000).repeat(100).replace(/E/g, "$&".repeat(2000))',
      error("argument-out-of-range"),
    ],
    [
      '["a", "a"].map(value.repeat(10000).repeat(50)).join("").length',
      1_000_000,
    ],
    [
      '["a", "a"].map(value.repeat(10000).repeat(50)).join("b")',
      error("argument-out-of-range"),
    ],
    ['"ab".repeat(tags[0])', error("wrong-argument-type")],
    ["publisher.repeat(2)", null],
    ['"abc".reverse()', "cba"],
    ['"a🧪b".reverse()', "b🧪a"],
    ['"".reverse()', ""],
    ["title.reverse()", "srialcÉ fo ygolocE"],
    ["publisher.reverse()", null],
    ["title.slice(0, 7)", "Ecology"],
    ["title.slice(11)", "Éclairs"],
    ["title.slice(-7)", "Éclairs"],
    ["title.slice(0, -8)", "Ecology of"],
    ["title.slice(5, 2)", ""],
    ["title.slice(99)", ""],
    ['"a🧪b".slice(1, 3)', "🧪"],
    ["title.slice(null)", null],
    ["title.slice(0, null)", null],
    ["title.slice(tags[0])", error("wrong-argument-type")],
    ["publisher.slice(0, 1)", null],
    ['"a  b  c".replace("  ", " ")', "a b c"],
    ['"aaa".replace("a", "b")', "bbb"],
    ['"abc".replace("x", "y")', "abc"],
    ['"abc".replace("", "-")', "-a-b-c-"],
    ['"a.b".replace(".", "$&$&")', "a$&$&b"],
    ['"abc".replace("b", "")', "ac"],
    ['title.replace("of", "and")', "Ecology and Éclairs"],
    ['title.replace(null, "a")', null],
    ['title.replace("a", null)', null],
    ['title.replace([1][0], "a")', error("wrong-argument-type")],
    ['publisher.replace("a", "b")', null],
    ['"a:b:c".split(":")', ["a", "b", "c"]],
    ['"a:b:c".split(":")[0]', "a"],
    ['"a:b:c".split(":", 2)', ["a", "b"]],
    ['"a:b:c".split(":", 0)', []],
    ['"a:b:c".split(":", 9)', ["a", "b", "c"]],
    ['"a:b:c".split(":", 4294967296)', ["a", "b", "c"]],
    ['"abc".split(":")', ["abc"]],
    ['"abc".split("")', ["a", "b", "c"]],
    ['"".split(":")', [""]],
    ['"a::b".split("::")', ["a", "b"]],
    ['"a-b".split(/(-)|(,)/)', ["a", "-", null, "b"]],
    ['"a-b-c".split(/(-)/, 2)', ["a", "-"]],
    ['"a:b:c".split(":", -1)', error("argument-out-of-range")],
    ['"a:b:c".split(":", 1.5)', error("argument-out-of-range")],
    ['"a:b".split(":", null)', null],
    ['"a:b".split(null)', null],
    ['"a:b".split([1][0])', error("wrong-argument-type")],
    ['title.split(" ").length', 3],
    ['title.split(" ")[1] == "of"', true],
    ['publisher.split(":")', null],
  ]);
});

describe("regular expressions", () => {
  vectors([
    ["/^Eco/.matches(title)", true],
    ["/^eco/.matches(title)", false],
    ["/^eco/i.matches(title)", true],
    ["/clairs$/.matches(title)", true],
    ["/^.{18}$/u.matches(title)", true],
    ["/\\d+/.matches(volume)", true],
    ["/\\d+/.matches(pages)", false],
    ['/to-read/i.matches("TO-READ")', true],
    ["/o/g.matches(title) && /o/g.matches(title)", true],
    [
      "[/o/g.matches(title), /o/g.matches(title), /o/g.matches(title)]",
      [true, true, true],
    ],
    ["/Eco/y.matches(title) && /Eco/y.matches(title)", true],
    ['/a/y.matches("ba")', false],
    ['/a/.matches("ba")', true],
    ['["a", "a"].map(/a/g.matches(value))', [true, true]],
    ['["a", "a"].map(/a/y.matches(value))', [true, true]],
    ['["a", "a"].map(value.replace(/a/y, "b"))', ["b", "b"]],
    ["/a/.matches(publisher)", null],
    ["/a/.matches(null)", null],
    ["/a/.matches([1][0])", error("wrong-argument-type")],
    ["/e/.matches(tags[0])", true],
    ['"a  b   c".replace(/\\s+/g, " ")', "a b c"],
    ['"a  b   c".replace(/\\s+/, " ")', "a b   c"],
    ['"Ada Lovelace".replace(/(\\w+) (\\w+)/, "$2, $1")', "Lovelace, Ada"],
    ['"abc".replace(/B/i, "x")', "axc"],
    ['"abc".replace(/(abc)/, "$10-$01-$<x$1>")', "abc0-abc-$<xabc>"],
    ['"aa".replace(/(?<x>a)/g, "$<x>$<missing>$<$1")', "a$<aa$<a"],
    ['"a".repeat(1000).replace(/(a)/g, "$1".repeat(1000)).length', 1_000_000],
    [
      '"a".repeat(1000).replace(/(a)/g, "$10".repeat(1000))',
      error("argument-out-of-range"),
    ],
    ['"abc".replace(/x/, "y")', "abc"],
    ['title.replace(/é/i, "e")', "Ecology of eclairs"],
    ['title.replace(/o/g, "0")', "Ec0l0gy 0f Éclairs"],
    ["title.replace(/o/g, null)", null],
    ['publisher.replace(/o/, "0")', null],
    ['"a:b—c".split(/[:—]/)', ["a", "b", "c"]],
    ['"a:b—c".split(/[:—]/, 2)', ["a", "b"]],
    ['"a1b22c".split(/\\d+/)', ["a", "b", "c"]],
    ['"abc".split(/x/)', ["abc"]],
    ["title.split(/\\s+/)[2]", "Éclairs"],
    ['"a:b:c".split(/:/, 4294967296)', ["a", "b", "c"]],
    ['"a-b".split(/(-)|(,)/)', ["a", "-", null, "b"]],
    ['"a-b".split(/(-)|(,)/).join("|")', "a|-||b"],
    ["title.split(/ /, -1)", error("argument-out-of-range")],
    ["publisher.split(/ /)", null],
    ["/a/ == /a/", true],
    ["/a/i == /a/i", true],
    ["/a/ == /a/i", false],
    ["/a/ == /b/", false],
    ['/a/ == "/a/"', false],
    ["/a/ != /a/g", true],
    ["[/a/] == [/a/]", true],
    ["/a/.toString()", "/a/"],
    ["/^the /i.toString()", "/^the /i"],
    ["/a\\/b/.toString()", "/a\\/b/"],
    ['"x" + /a/g', "x/a/g"],
    ['[/a/, /b/].join("|")', "/a/|/b/"],
    ["/a/.isTruthy()", true],
    ["!/a/", false],
    ["/a/ < /b/", error("wrong-operand-type")],
    ["/a/ >= /a/", error("wrong-operand-type")],
    ['/a/.isType("regexp")', true],
    ['/a/.isType("string")', false],
    ['/a/.isType("any")', true],
    [
      "[/b/, /a/].sort()",
      [
        { type: "regexp", regexp: /b/ },
        { type: "regexp", regexp: /a/ },
      ],
    ],
    ["[null, /a/, 1].sort()", [1, { type: "regexp", regexp: /a/ }, null]],
    ["[/a/, /a/, /a/i].unique().length", 2],
    ["[/a/].contains(/a/)", true],
    ["list(/a/).length", 1],
    ["tags.filter(/read/i.matches(value)).length", 2],
    ["creators.map(/^Ada/.matches(value)).contains(false)", true],
  ]);
});

describe("number methods", () => {
  vectors([
    ["(2.5).round()", 3],
    ["(2.4).round()", 2],
    ["(3.14159).round(2)", 3.14],
    ["(1234).round(-2)", 1200],
    ["(2.1).ceil()", 3],
    ["(2.9).floor()", 2],
    ["(-3).abs()", 3],
    ["(0).isEmpty()", false],
    ["number(volume).round()", 12],
    ["number(pages).round()", error("unparseable-text")],
    ["(2.5).round(null)", null],
    ["(1).round(400)", error("argument-out-of-range")],
    ["(1).round(-400)", error("argument-out-of-range")],
    ["(1.005).toFixed(2)", "1.00"],
    ["(2).toFixed(1)", "2.0"],
    ["(2.567).toFixed(0)", "3"],
    ["(-1.5).toFixed(1)", "-1.5"],
    ["(1).toFixed(100).length", 102],
    ["(1).toFixed(101)", error("argument-out-of-range")],
    ["(1).toFixed(-1)", error("argument-out-of-range")],
    ["(2.567).toFixed(1.5)", "2.6"],
    ["(1).toFixed(null)", null],
    ['(1).toFixed(["a"][0])', error("wrong-argument-type")],
    ["number(volume).toFixed(1)", "12.0"],
    ['number(volume).toFixed(1) == "12.0"', true],
    ["number(pages).toFixed(1)", error("unparseable-text")],
  ]);
});

describe("list methods", () => {
  vectors([
    ['["Read"].icontains("read")', true],
    ['["read"].icontains("READ")', true],
    ['["Reading"].icontains("read")', false],
    ['["Müller"].icontains("muller")', true],
    ['["Muller"].icontains("MÜLLER")', true],
    ['[1].icontains("1")', false],
    ['[null].icontains("null")', false],
    ['[].icontains("read")', false],
    ['tags.contains("to-read")', true],
    ['tags.contains("To-Read")', true],
    ['tags.contains("TO-READ")', false],
    ['tags.contains("to")', false],
    ["tags.contains(null)", false],
    ["[1, null].contains(null)", true],
    ['[1, 2].contains("1")', false],
    ['tags.containsAny("x", "methods")', true],
    ['tags.containsAny(["x", "methods"])', true],
    ['tags.containsAny("x", "y")', false],
    ["tags.containsAny()", false],
    ['tags.containsAll("to-read", "methods")', true],
    ['tags.containsAll(["to-read", "x"])', false],
    ["tags.isEmpty()", false],
    ["[].isEmpty()", true],
    ["tags.length", 3],
    ["[].length", 0],
    ["tags[0]", "methods"],
    ["tags[-1]", "To-Read"],
    ["tags[3]", null],
    ["tags[-4]", null],
    ["tags[0.5]", error("invalid-index")],
    ['tags["0"]', error("invalid-index")],
    ["tags[null]", null],
    ['tags[0].startsWith("meth")', true],
    ["[1][0].lower()", error("wrong-subject-type")],
    ['[1][0].contains("a")', error("wrong-subject-type")],
  ]);
});

describe("membership in a literal list", () => {
  const lists = [
    ['["ART2FULL", "B", "B", "C"]', ['"B"', '"art2full"']],
    ['[1, "1", 2, true, false, null, ""]', ["1", '"x"']],
    ["[0, -0, 12]", ["0", "-1"]],
    ['["12", 12, null, null]', ['"12"', '""']],
    ["[]", ["null", "1"]],
    ['[volume, "x", 1]', ["volume", "publisher"]],
    ["[-1, 1]", ["-1", "0"]],
    ['[date("2024-07-15"), "2024-07-15"]', ['date("2024-07-15")', "null"]],
    ['[today(), "x"]', ["today()", '"2024-07-15"']],
    ['[/a/, "a"]', ['"a"', "/a/"]],
    ['[["a"], "a"]', ['"a"', '["a"]']],
  ] as const;
  const specialCalls = [
    "containsAny()",
    "containsAll()",
    'containsAny("q", "B", 2)',
    'containsAll("B", "C", "ART2FULL")',
    'containsAll("B", "q")',
    'containsAny(["q", null])',
    'containsAll([1, "1", true])',
    'containsAny("q", date("x"))',
  ];
  const cases = [
    ...lists.flatMap(([list, args]) =>
      ["contains", "containsAny", "containsAll"].flatMap((method) =>
        args.map((arg) => [list, `${method}(${arg})`] as const),
      ),
    ),
    ...specialCalls.map(
      (call) =>
        [
          call === 'containsAll([1, "1", true])' ? lists[1][0] : lists[0][0],
          call,
        ] as const,
    ),
  ];
  it.each(cases)("%s.%s answers as the scan", (list, call) => {
    const reference = valueOf(`${list}.filter(true).${call}`);
    expect(valueOf(`${list}.${call}`)).toEqual(reference);
  });

  vectors([
    ['["ART2FULL", "B"].contains("B")', true],
    ['["ART2FULL", "B"].contains("b")', false],
    ['[1, 2].contains("1")', false],
    ['["1", "2"].contains(1)', false],
    ["[0].contains(-0)", true],
    ["[null].contains(null)", true],
    ['["a"].contains(null)', false],
    ["[true].contains(1)", false],
    ['["B", "B"].containsAll("B")', true],
    ['["a"].contains(["a"])', false],
    ['["2024-07-15"].contains(date("2024-07-15"))', false],
    ['["a"].contains(date("x"))', error("unparseable-text")],
    ['!["ART2FULL"].contains("ART2FULL")', false],
  ]);

  it("finds the Items whose key is in a long key list", () => {
    const keys = Array.from({ length: 500 }, (_, i) => `K${i}`);
    const { root } = plan(`${JSON.stringify(keys)}.contains(volume)`);
    const items = Array.from({ length: 500 }, (_, i) =>
      item({ fields: { volume: i % 2 !== 0 ? `K${i}` : `none${i}` } }),
    );
    const found = items.filter((each) => matches(root, each, CLOCK)).length;
    expect(found).toBe(250);
  });
});

describe("list helpers", () => {
  vectors([
    ["[1, [2, 3]].flat()", [1, 2, 3]],
    ["[1, [2, [3]]].flat()", [1, 2, [3]]],
    ["[[], [null]].flat()", [null]],
    ["tags.flat()", ["methods", "to-read", "To-Read"]],
    ["[].flat()", []],
    ["null.flat()", null],
    ["if(attachments, null, tags).flat()", null],
    ['tags.join("; ")', "methods; to-read; To-Read"],
    [
      'creators.join(", ")',
      "Ada Lovelace, World Health Organization, Ada Lovelace",
    ],
    ['[1, null, "a", true].join("-")', "1--a-true"],
    ['[null, null].join(",")', ","],
    ['[[1, 2], 3].join("|")', "1, 2|3"],
    ['[today(), duration("P1D")].join(" ")', "2024-07-15 P1D"],
    ['[].join(",")', ""],
    ['tags.join("")', "methodsto-readTo-Read"],
    ["tags.join(publisher)", null],
    ['null.join(",")', null],
    ["tags.reverse()", ["To-Read", "to-read", "methods"]],
    ["[1, [2, 3], null].reverse()", [null, [2, 3], 1]],
    ["[].reverse()", []],
    ["tags.reverse() == tags", false],
    ["tags.reverse().reverse() == tags", true],
    ["null.reverse()", null],
    ["tags.slice(0, 2)", ["methods", "to-read"]],
    ["tags.slice(1)", ["to-read", "To-Read"]],
    ["tags.slice(-1)", ["To-Read"]],
    ["tags.slice(-2, -1)", ["to-read"]],
    ["tags.slice(0, -1)", ["methods", "to-read"]],
    ["tags.slice(2, 1)", []],
    ["tags.slice(5)", []],
    ["tags.slice(0, 99)", ["methods", "to-read", "To-Read"]],
    ["tags.slice(0, 0)", []],
    ["tags.slice(1.5)", ["to-read", "To-Read"]],
    ["[].slice(0)", []],
    ["tags.slice(0, 2).length", 2],
    ["tags.slice(null)", null],
    ["tags.slice(0, null)", null],
    ["null.slice(0)", null],
    ['["b", "a", "b", "a"].unique()', ["b", "a"]],
    ["creators.unique()", ["Ada Lovelace", "World Health Organization"]],
    ['["a", "A"].unique()', ["a", "A"]],
    ['[1, "1", true].unique()', [1, "1", true]],
    ["[null, null, 1].unique()", [null, 1]],
    [
      "[[1, 2], [1, 2], [2, 1]].unique()",
      [
        [1, 2],
        [2, 1],
      ],
    ],
    [
      '[date("2020-01-15 10:30"), date("2020-01-15"), date("2020")].unique().toString()',
      "2020-01-15T10:30:00Z",
    ],
    ['[date("2020-01-15"), date("2020-01-16")].unique().length', 2],
    ['[duration("1d"), duration("24h"), duration("P1D")].unique().length', 2],
    ["[].unique()", []],
    ["null.unique()", null],
    ["[3, 1, 2].sort()", [1, 2, 3]],
    ["[1.5, -2, 0].sort()", [-2, 0, 1.5]],
    ['["b", "a", "c"].sort()', ["a", "b", "c"]],
    [
      '["9", "10", "Zebra", "Éclair", "eclair"].sort()',
      ["10", "9", "eclair", "Éclair", "Zebra"],
    ],
    ["tags.reverse().sort()", ["methods", "to-read", "To-Read"]],
    ["[true, false, true].sort()", [false, true, true]],
    [
      '[date("2020-06"), date("2020-01-15 10:30"), date("2020"), date("2020-01-15")].sort().toString()',
      "2020, 2020-01-15, 2020-01-15T10:30:00Z, 2020-06",
    ],
    [
      '[null, [1], duration("1d"), today(), "a", 2, true].sort().toString()',
      "true, 2, a, 2024-07-15, P1D, 1, null",
    ],
    ['[null, "b", null, "a"].sort()', ["a", "b", null, null]],
    ['[2, "1", 1, "2"].sort()', [1, 2, "1", "2"]],
    ['[duration("2d"), duration("1d")].sort().toString()', "P2D, P1D"],
    ["[[2], [1]].sort()", [[2], [1]]],
    [
      '[date("2020-01-15"), date("2020-01-15 00:00")].sort().toString()',
      "2020-01-15, 2020-01-15T00:00:00Z",
    ],
    [
      '[date("2020-01-15 10:30:00.0000002Z"), date("2020-01-15 10:30:00.0000001Z")].sort().toString()',
      "2020-01-15T10:30:00.0000001Z, 2020-01-15T10:30:00.0000002Z",
    ],
    ["[].sort()", []],
    ["tags.sort() == tags", true],
    ["null.sort()", null],
  ]);
});

describe("element expressions", () => {
  vectors([
    ['tags.filter(value.contains("read"))', ["to-read"]],
    ['tags.filter(value.lower() == "to-read")', ["to-read", "To-Read"]],
    ['creators.filter(value.contains("Lovelace")).length', 2],
    ["creators.filter(index == 0)", ["Ada Lovelace"]],
    ["[1, 2, 3].filter(value > 1)", [2, 3]],
    ["tags.filter(true)", ["methods", "to-read", "To-Read"]],
    ["tags.filter(null)", []],
    ["tags.map(value.lower())", ["methods", "to-read", "to-read"]],
    ["tags.map(index)", [0, 1, 2]],
    ["[1, 2].map(value * 2)", [2, 4]],
    ["[1, null].map(value.isEmpty())", [false, true]],
    ["[1, 2].map(title)", ["Ecology of Éclairs", "Ecology of Éclairs"]],
    ["tags.reduce(acc + value.length, 0)", 21],
    ["[1, 2, 3].reduce(acc + value, 0)", 6],
    ["[1, 2, 3].reduce(acc * value, 1)", 6],
    ['tags.reduce(acc + ", " + value, "")', ", methods, to-read, To-Read"],
    ["[1, 2].reduce(index, null)", 1],
    ["tags.reduce(acc + value, null)", "methodsto-readTo-Read"],
    ["[1, 2].reduce(acc + value, null)", null],
    ["[].reduce(acc, null)", null],
    ["[].filter(value)", []],
    ["[].map(value)", []],
    ["[].reduce(acc + value, 0)", 0],
    ["tags[9].filter(value)", null],
    ["if(false, tags).map(value)", null],
    ["tags[9].reduce(acc, 0)", null],
    ["tags[0].filter(value)", error("wrong-subject-type")],
    ["tags[0].map(value)", error("wrong-subject-type")],
    ["tags[0].reduce(acc, 0)", error("wrong-subject-type")],
    ["[[1, 2], [3]].map(value.map(value * 10))", [[10, 20], [30]]],
    ['[["a"], ["b", "c"]].map(value.filter(index == 0))', [["a"], ["b"]]],
    ["[[1, 2], [3]].reduce(acc + value.filter(value > acc).length, 0)", 3],
    ["[1, 2].reduce(acc + [10, 20].reduce(acc + value, 0), 0)", 60],
    ["[[1], [2, 3]].map(index + value.length)", [1, 3]],
  ]);

  it("binds value, index, and acc only inside the expression", () => {
    const named = item({
      custom: { value: "field", index: "5", acc: "sum" },
      tags: ["a", "b"],
    });
    expect(valueOf("value", named)).toBe("field");
    expect(valueOf("index", named)).toBe("5");
    expect(valueOf("acc", named)).toBe("sum");
    expect(valueOf("tags.map(value)", named)).toEqual(["a", "b"]);
    expect(valueOf("tags.map(index)", named)).toEqual([0, 1]);
    expect(valueOf('tags.map(custom["value"])', named)).toEqual([
      "field",
      "field",
    ]);
    expect(valueOf("tags.reduce(acc + value, index)", named)).toBe("5ab");
    expect(valueOf("tags.map(acc)", named)).toEqual(["sum", "sum"]);
    expect(valueOf("tags.filter(acc)", named)).toEqual(["a", "b"]);
    expect(valueOf("tags.map(acc)")).toEqual([null, null, null]);
    expect(plan("tags.filter(acc)").customFields).toMatchObject([
      { name: "acc", bare: true },
    ]);
    expect(plan("tags.reduce(acc, value)").customFields).toMatchObject([
      { name: "value", bare: true },
    ]);
    expect(plan("tags.reduce(acc + value + index, 0)").customFields).toEqual(
      [],
    );
  });
});

describe("relation lists", () => {
  vectors([
    ["creators.length", 3],
    ['creators.contains("Ada Lovelace")', true],
    ['creators.contains("World Health Organization")', true],
    ['creators.contains("Lovelace")', false],
    ["creators[0] == creators[2]", true],
    [
      'creators == ["Ada Lovelace", "World Health Organization", "Ada Lovelace"]',
      true,
    ],
    ['creators == ["Ada Lovelace", "World Health Organization"]', false],
    ['collections.contains("Thesis/Methods")', true],
    ['collections.contains("Methods")', false],
    ['collections.contains("Thesis")', false],
    ["collections.length", 2],
    ['collections.within("Thesis")', true],
    ['collections.within("Thesis/Methods")', true],
    ['collections.within("Course")', true],
    ['collections.within("Methods")', false],
    ['collections.within("Thes")', false],
    ['collections.within("Thesis/Methods/Deep")', false],
    ['collections.within("thesis")', false],
    ["collections.within(publisher)", null],
  ]);
});

describe("creators.named", () => {
  vectors([
    ['creators.named("Lovelace")', true],
    ['creators.named("LOVELACE")', true],
    ['creators.named("Lovelace Ada")', true],
    ['creators.named("health world")', true],
    ['creators.named("Love")', false],
    ['creators.named("Ada Organization")', false],
    ['creators.named("Turing", "lovelace")', true],
    ['creators.named("Turing", "Hopper")', false],
    ['creators.named("Lovelace", publisher)', null],
  ]);

  it("refuses creators.named() with no name", () => {
    expect(problem("creators.named()")).toMatchObject({
      code: "wrong-argument-count",
      reason: ["names", "creators.named"],
    });
  });

  const named = (firstName: string, lastName: string) =>
    item({
      creators: [
        {
          firstName,
          lastName,
          fieldMode: 0,
          creatorType: "author",
          primary: true,
        },
      ],
    });

  it.each([
    { first: "Hans", last: "Müller", typed: "muller", expected: true },
    { first: "Bjørn", last: "Straße", typed: "bjorn strasse", expected: true },
    { first: "三", last: "张", typed: "张三", expected: true },
    { first: "三", last: "张", typed: "三张", expected: true },
    { first: "三", last: "张", typed: "三 张", expected: true },
    { first: "三", last: "张", typed: "张", expected: true },
    { first: "三", last: "张", typed: "张四", expected: false },
    { first: "Ada", last: "Lovelace", typed: "AdaLovelace", expected: false },
  ])(
    "$first $last named $typed gives $expected",
    ({ first, last, typed, expected }) => {
      expect(
        valueOf(`creators.named(${JSON.stringify(typed)})`, named(first, last)),
      ).toBe(expected);
    },
  );
});

describe("first author", () => {
  const creator = (
    lastName: string,
    creatorType: string,
    options: { firstName?: string; primary?: boolean; fieldMode?: 0 | 1 } = {},
  ) => ({
    firstName: options.firstName ?? "",
    lastName,
    fieldMode: options.fieldMode ?? 0,
    creatorType,
    primary: options.primary ?? false,
  });

  const HANDBOOK = item({
    itemType: "book",
    creators: [
      creator("Hopper", "editor", { firstName: "Grace" }),
      creator("Lovelace", "author", { firstName: "Ada", primary: true }),
    ],
  });
  const EDITED = item({
    itemType: "book",
    creators: [
      creator("Translator", "translator"),
      creator("Hopper", "editor", { firstName: "Grace" }),
    ],
  });
  const FILM = item({
    itemType: "film",
    creators: [
      creator("Writer", "scriptwriter"),
      creator("Kubrick", "director", { firstName: "Stanley", primary: true }),
    ],
  });

  it("takes the first creator of the primary creator type", () => {
    expect(valueOf("firstAuthor.family", HANDBOOK)).toBe("Lovelace");
    expect(valueOf("firstAuthor.role", HANDBOOK)).toBe("author");
    expect(valueOf("firstAuthor.family", FILM)).toBe("Kubrick");
    expect(valueOf("firstAuthor.fullName", ARTICLE)).toBe("Ada Lovelace");
  });

  it("falls back to an editor when no creator has the primary type", () => {
    expect(valueOf("firstAuthor.family", EDITED)).toBe("Hopper");
    expect(valueOf("firstAuthor.role", EDITED)).toBe("editor");
  });

  it("is null for an Item without a Primary Creator", () => {
    const translated = item({
      creators: [creator("Translator", "translator")],
    });

    expect(valueOf("firstAuthor", translated)).toBeNull();
    expect(valueOf("firstAuthor.family", translated)).toBeNull();
    expect(valueOf("firstAuthor.family", item())).toBeNull();
  });

  it("reads a one-field name as literal", () => {
    const report = item({
      creators: [
        creator("World Health Organization", "author", {
          primary: true,
          fieldMode: 1,
        }),
      ],
    });

    expect(valueOf("firstAuthor.literal", report)).toBe(
      "World Health Organization",
    );
    expect(valueOf("firstAuthor.family", report)).toBe("");
  });

  it("filters by a member", () => {
    expect(
      matches(plan('firstAuthor.family == "Lovelace"').root, HANDBOOK, CLOCK),
    ).toBe(true);
    expect(
      matches(plan('firstAuthor.family == "Hopper"').root, HANDBOOK, CLOCK),
    ).toBe(false);
  });
});

describe("now() and today()", () => {
  vectors([
    ["now().toString()", "2024-07-15T12:00:00Z"],
    ["now().timestamp", 1_721_044_800_000],
    ["today().toString()", "2024-07-15"],
    ["today().hour", 0],
    ["now() == now()", true],
    ["today() == now().date()", true],
    ["now() >= today()", true],
    ["now() > today()", false],
    ['now().isType("date")', true],
    ['duration("1d").isType("duration")', true],
    ["today().isEmpty()", false],
  ]);
});

describe("date()", () => {
  vectors([
    ['date("2020-01-15").year', 2020],
    ['date("2020-01-15").month', 1],
    ['date("2020-01-15").day', 15],
    ['date("2020-03").day', null],
    ['date("2020").month', null],
    ['date("2020").year', 2020],
    ['date("2020-01-15").hour', 0],
    ['date("2020-01-15 10:30").hour', 10],
    ['date("2020-01-15T10:30:00Z").timestamp', 1_579_084_200_000],
    ['date("2020-01-15T10:30:00.123Z").millisecond', 123],
    ['date("2020-01-15 10:30+02:00").hour', 8],
    ['date("20200115") == date("2020-01-15")', true],
    ['date("202001151030").hour', 10],
    ['date("2024-02-29").day', 29],
    ['date("banana")', error("unparseable-text")],
    ['date("2020-13-01")', error("unparseable-text")],
    ['date("2021-02-29")', error("unparseable-text")],
    ['date("2020-01-15 25:00")', error("unparseable-text")],
    ["date(publisher)", null],
    ["date(null)", null],
  ]);
});

describe("duration()", () => {
  vectors([
    ['duration("P1Y") == duration("1 year")', true],
    ['duration("-2 weeks") == duration("-P2W")', true],
    ['duration("2 weeks") == duration("14 days")', true],
    ['duration("P2W") == duration("14 days")', true],
    ['duration("90m") == duration("PT90M")', true],
    ['duration("1M") == duration("1 month")', true],
    ['duration("1M") == duration("1m")', false],
    ['duration("nonsense")', error("unparseable-text")],
    ["duration(publisher)", null],
    ['duration("1 day") && true', true],
    ['duration("0 days") || false', false],
  ]);
});

describe("date text", () => {
  vectors([
    ['date("2020-01-15").toString()', "2020-01-15"],
    ['date("2020-03").toString()', "2020-03"],
    ['date("2020").toString()', "2020"],
    ['date("2020-01-15 10:30").toString()', "2020-01-15T10:30:00Z"],
    ['"P: " + duration("1 year")', "P: P1Y"],
    ['"on " + today()', "on 2024-07-15"],
    ['[today(), duration("P1D")].toString()', "2024-07-15, P1D"],
  ]);
});

describe("date comparison", () => {
  vectors([
    ['date("2020") == date("2020-06-15")', true],
    ['date("2020") != date("2021-01-01")', true],
    ['date("2020") > date("2019-12-31")', true],
    ['date("2020") > date("2020-01-01")', false],
    ['date("2020") >= date("2020-12-31")', true],
    ['date("2020") <= date("2020-01-01")', true],
    ['date("2020") < date("2020-06-01")', false],
    ['date("2020") < date("2021")', true],
    ['date("2020-05") < date("2020-06")', true],
    ['date("2020-05") <= date("2020-05-31")', true],
    ['date("2020-02") == date("2020-02-29")', true],
    ['date("2021-02") == date("2021-02-28")', true],
    ['date("2021-02") < date("2021-03-01")', true],
    ['date("2020-12-31") < date("2021")', true],
    ['date("2020") < date("2021-01-01")', true],
    ['date("2020-01-15 10:30") < date("2020-01-15 10:31")', true],
    ['date("2020-01-15 10:30") == date("2020-01-15 10:31")', false],
    ['date("2020-01-15 10:30:00.5") > date("2020-01-15 10:30")', true],
    ['date("2020-01-15 10:30") == date("2020-01-15")', true],
    ['date("2020-01-15") == date("2020-01-15 10:30")', true],
    ['date("2020-01-15") < date("2020-01-15 23:59")', false],
    ['date("2020-01-15") <= date("2020-01-15 23:59")', true],
    ['date("2020") >= date("2020-12-31 23:59")', true],
    ['date("2020-01-15T23:30:00-05:00") == date("2020-01-16")', true],
    ['date("2020") == "2020"', false],
    ['date("2020") > "2019"', error("wrong-operand-type")],
    ['date("2020") > 5', error("wrong-operand-type")],
    ['duration("1d") > duration("2d")', error("wrong-operand-type")],
    ['duration("1d") == "P1D"', false],
    ["publisher < today()", null],
    ['[date("2020")].contains(date("2020-06-15"))', true],
  ]);
});

describe("date arithmetic", () => {
  vectors([
    ['(date("2020-01-15") + duration("1 month")).toString()', "2020-02-15"],
    ['(duration("1 year") + date("2020-01-15")).toString()', "2021-01-15"],
    ['(date("2020-01-31") + duration("1M")).toString()', "2020-02-29"],
    ['(date("2020") + duration("1M")).toString()', "2020"],
    ['(date("2020-01") - duration("1M")).toString()', "2019-12"],
    ['(date("2020") + duration("1M")) == date("2020-01-15")', true],
    ['(date("2020") + duration("1M")) == date("2020-12-31")', true],
    ['(date("2020") + duration("1M")) < date("2021-01-01")', true],
    ['(date("2020") + duration("1M")) == date("2021-01-15")', false],
    ['(date("2020") + duration("12M")) == date("2021-01-15")', true],
    ['(date("2020-03") + duration("10d")) == date("2020-03-05")', true],
    ['(date("2020-03") + duration("10d")) == date("2020-04-05")', false],
    ['(date("2020-03") + duration("31d")) == date("2020-04-30")', true],
    [
      '(date("2020-01-15") - duration("12h")).toString()',
      "2020-01-14T12:00:00Z",
    ],
    ['(now() - duration("1d")).toString()', "2024-07-14T12:00:00Z"],
    ['now() - duration("7 days") < now()', true],
    ['publisher + duration("1d")', null],
    ['date("2020") + duration("P300000Y")', error("date-out-of-range")],
    ['[now()][0] - duration("P300000Y")', error("date-out-of-range")],
  ]);
});

describe("date methods and properties", () => {
  vectors([
    ['date("2020-01-15 10:30").date().toString()', "2020-01-15"],
    ['date("2020").date().toString()', "2020"],
    ['date("2020-01-15 10:30:45").time()', "10:30:45"],
    ['date("2020-01-15").time()', "00:00:00"],
    [
      'date("2020-01-15 10:30").format("YYYY/MM/DD HH:mm:ss")',
      "2020/01/15 10:30:00",
    ],
    ['date("2020-03").format("YYYY-MM-DD")', "2020-03-01"],
    ['date("2020-01-15").format(publisher)', null],
    ["now().relative()", "just now"],
    ['(now() - duration("3 days")).relative()', "3 days ago"],
    ['(now() + duration("2h")).relative()', "in 2 hours"],
    ["today().relative()", "today"],
    ['(today() - duration("1d")).relative()', "1 day ago"],
    ['date("2020-03-01").relative()', "4 years ago"],
    ['date("2020-03").year', 2020],
    ['date("2020-03").month', 3],
  ]);
});

describe("date fields", () => {
  const dated = (fields: Record<string, string>) =>
    item({ fields, dateAdded: "2020-01-07T06:00:00Z" });

  it.each([
    ["2020-03-15 2020-03-15", "date.toString()", "2020-03-15"],
    ["2019-11-00 November 2019", "date.toString()", "2019-11"],
    ["2019-11-00 November 2019", 'date == date("2019-11-30")', true],
    ["2018-00-00 2018", 'date > date("2017-12-31")', true],
    ["0000-00-00 circa 1850", "date.toString()", "1850"],
    ["0000-00-00 circa 1850", 'date == date("1850-06")', true],
    ["0000-00-00 1990-1991", "date.year", 1990],
    ["0000-00-00 forthcoming", "date", null],
    ["0000-00-00 0999", "date", null],
    ["0000-00-00 3000", "date", null],
    ["2021-02-30 2021-02-30", "date.toString()", "2021-02"],
  ])("reads the date %j: %s gives %j", (stored, expression, expected) => {
    expect(valueOf(expression, dated({ date: stored }))).toEqual(expected);
  });

  it("reads filingDate and the type-specific fields of date as calendar dates", () => {
    expect(
      valueOf(
        "filingDate.toString()",
        dated({ filingDate: "2021-06-00 June 2021" }),
      ),
    ).toBe("2021-06");
    expect(
      valueOf("issueDate.year", dated({ issueDate: "2020-05-04 2020-05-04" })),
    ).toBe(2020);
  });

  it.each([
    ["originalDate", "1850-03-00 March 1850"],
    ["originalDate", "March 1850"],
    ["priorityDate", "1850-03-00 March 1850"],
    ["priorityDate", "March 1850"],
  ])("reads %s stored as %j as a calendar date", (field, stored) => {
    const of = dated({ [field]: stored });

    expect(valueOf(`${field}.toString()`, of)).toBe("1850-03");
    expect(valueOf(`${field}.year`, of)).toBe(1850);
  });

  it("reads dateAdded and dateModified as timestamps", () => {
    const of = dated({});

    expect(valueOf("dateAdded.toString()", of)).toBe("2020-01-07T06:00:00Z");
    expect(valueOf("dateModified.toString()", of)).toBe("2020-01-01T00:00:00Z");
    expect(valueOf("dateAdded > dateModified", of)).toBe(true);
  });

  it.each([
    ["2020-01-07 04:00:00", "accessDate.toString()", "2020-01-07T04:00:00Z"],
    ["2020-01-07 04:00:00", "accessDate < dateAdded", true],
    ["2020-01-07", "accessDate.toString()", "2020-01-07"],
    ["2020-01-07", "accessDate == dateAdded", true],
    ["yesterday", "accessDate", null],
    ["2021-02-30 10:00:00", "accessDate", null],
    ["2020-01-07 04:00:60", "accessDate", null],
  ])("reads the accessDate %j: %s gives %j", (stored, expression, expected) => {
    expect(valueOf(expression, dated({ accessDate: stored }))).toEqual(
      expected,
    );
  });
});

describe("the query time zone", () => {
  const NEW_YORK: QueryClock = {
    now: Temporal.Instant.from("2020-01-08T02:00:00Z"),
    timeZone: "America/New_York",
  };
  const inNewYork = (expression: string, of: QueryItem = ARTICLE) =>
    valueOf(expression, of, NEW_YORK);

  it("defines today() and .date() on a timestamp", () => {
    expect(inNewYork("today().toString()")).toBe("2020-01-07");
    expect(inNewYork("now().date().toString()")).toBe("2020-01-07");
    expect(inNewYork("today() == now().date()")).toBe(true);
    expect(
      valueOf("today().toString()", ARTICLE, { ...NEW_YORK, timeZone: "UTC" }),
    ).toBe("2020-01-08");
  });

  it("compares a timestamp with a calendar day on the day of the zone", () => {
    const at = (instant: string) => item({ dateAdded: instant });

    expect(inNewYork("dateAdded >= today()", at("2020-01-07T06:00:00Z"))).toBe(
      true,
    );
    expect(inNewYork("dateAdded >= today()", at("2020-01-07T04:00:00Z"))).toBe(
      false,
    );
    expect(
      inNewYork('dateAdded == date("2020-01-06")', at("2020-01-07T04:00:00Z")),
    ).toBe(true);
  });

  it("gives the parts, the time, and the format of a timestamp in the zone", () => {
    expect(inNewYork("now().day")).toBe(7);
    expect(inNewYork("now().hour")).toBe(21);
    expect(inNewYork("now().time()")).toBe("21:00:00");
    expect(inNewYork('now().format("YYYY-MM-DD HH:mm")')).toBe(
      "2020-01-07 21:00",
    );
    expect(inNewYork('date("2020-01-08").timestamp')).toBe(1_578_459_600_000);
  });

  it("reads a time without an offset as a wall-clock time in the zone", () => {
    expect(inNewYork('date("2020-01-07 23:00").timestamp')).toBe(
      1_578_456_000_000,
    );
    expect(inNewYork('date("2020-01-07 23:00") == today()')).toBe(true);
  });

  it("counts relative() calendar days from today in the zone", () => {
    expect(inNewYork('date("2020-01-07").relative()')).toBe("today");
    expect(inNewYork('date("2020-01-08").relative()')).toBe("in 1 day");
    expect(
      valueOf('date("2020-01-08").relative()', ARTICLE, {
        ...NEW_YORK,
        timeZone: "UTC",
      }),
    ).toBe("today");
  });

  it("adds calendar days by the wall clock of the zone, across a change of offset", () => {
    expect(inNewYork('(date("2020-03-08 00:00") + duration("1d")).hour')).toBe(
      0,
    );
    expect(inNewYork('(date("2020-03-08 00:00") + duration("24h")).hour')).toBe(
      1,
    );
    expect(inNewYork('(date("2020-01-07") + duration("1h")).toString()')).toBe(
      "2020-01-07T06:00:00Z",
    );
  });
});

describe("validation", () => {
  it("states the registered call and given argument count", () => {
    expect(problem("title.contains()")).toMatchObject({
      kind: "arity",
      callee: {
        name: "contains",
        receiver: { type: "string", at: { from: 0, to: 5 }, field: "title" },
      },
      at: { from: 0, to: 16 },
      given: 0,
    });
  });

  it.each([
    [
      "if(true)",
      {
        kind: "arity",
        callee: { name: "if" },
        at: { from: 0, to: 8 },
        given: 1,
      },
    ],
    [
      "tags.filter()",
      {
        kind: "arity",
        callee: {
          name: "filter",
          receiver: {
            type: "list",
            at: { from: 0, to: 4 },
            field: "tags",
          },
        },
        at: { from: 0, to: 13 },
        given: 0,
      },
    ],
  ] as const)("states the arity fault for %s", (expression, expected) => {
    expect(problem(expression)).toMatchObject(expected);
  });

  it.each([
    [
      "date(5)",
      {
        kind: "argument-type",
        callee: { name: "date" },
        at: { from: 5, to: 6 },
        index: 0,
        found: "a number",
        expected: "a string or a date",
      },
    ],
    [
      "title.startsWith(5)",
      {
        kind: "argument-type",
        callee: {
          name: "startsWith",
          receiver: {
            type: "string",
            at: { from: 0, to: 5 },
            field: "title",
          },
        },
        at: { from: 17, to: 18 },
        index: 0,
        found: "a number",
        expected: "a string",
      },
    ],
  ] as const)(
    "states the argument-type fault for %s",
    (expression, expected) => {
      expect(problem(expression)).toMatchObject(expected);
    },
  );

  it.each([
    ["true + 1", "+", ["boolean", "number"]],
    ["[1] + 1", "+", ["list", "number"]],
    ['"a" - 1', "-", ["string", "number"]],
    ['"a" * "b"', "*", ["string", "string"]],
    ["volume * 2", "*", ["string", "number"]],
    ["title * 2", "*", ["string", "number"]],
    ["tags / 2", "/", ["list", "number"]],
    ["1 % true", "%", ["number", "boolean"]],
    ['date("2020-01-15") - date("2020-01-14")', "-", ["date", "date"]],
    ["now() + 1", "+", ["date", "number"]],
    ['duration("1d") + duration("1d")', "+", ["duration", "duration"]],
    ['duration("1d") - now()', "-", ["duration", "date"]],
    ['-"a"', "-", ["string"]],
    ["-title", "-", ["string"]],
    ["-today()", "-", ["date"]],
  ] as const)(
    "states the operand-type fault for %s",
    (expression, operator, types) => {
      expect(problem(expression)).toMatchObject({
        kind: "operand-type",
        operator,
        operands: types.map((type) => ({ type })),
        at: { from: 0, to: expression.length },
      });
      expect(codeOfFault(problem(expression), ITEMS)).toBe(
        "wrong-operand-type",
      );
    },
  );

  it.each([
    "null + 1",
    "-null",
    "tags[0] * 2",
    "-tags[0]",
    "title + 1",
    'publisher + duration("1d")',
    "[1] + [2]",
    'today() - duration("1d")',
  ])("plans the arithmetic %s", (expression) => {
    expect(plan(expression).root).toBeDefined();
  });

  it("plans a cross-type ordering with a warning", () => {
    expect(plan('date > "2019"').warnings).toMatchObject([
      { kind: "constant", operator: ">" },
    ]);
  });

  it("states that the custom field collection is unreadable", () => {
    expect(problem("custom")).toEqual({
      kind: "unreadable",
      name: "custom",
      at: { from: 0, to: 6 },
    });
  });

  it("states an unknown global function as facts", () => {
    expect(problem('contains(title, "a")')).toEqual({
      kind: "unknown",
      role: "global",
      name: "contains",
      at: { from: 0, to: 8 },
    });
  });

  it.each([
    [
      "now > 3",
      {
        kind: "unknown",
        role: "field",
        name: "now",
        at: { from: 0, to: 3 },
      },
    ],
    [
      'title.includes("a")',
      {
        kind: "unknown",
        role: "method",
        name: "includes",
        at: { from: 6, to: 14 },
        receiver: {
          type: "string",
          at: { from: 0, to: 5 },
          field: "title",
        },
      },
    ],
    [
      "title.round()",
      {
        kind: "unknown",
        role: "method",
        name: "round",
        at: { from: 6, to: 11 },
        receiver: {
          type: "string",
          at: { from: 0, to: 5 },
          field: "title",
        },
      },
    ],
    [
      "title.lenght",
      {
        kind: "unknown",
        role: "property",
        name: "lenght",
        at: { from: 6, to: 12 },
        receiver: {
          type: "string",
          at: { from: 0, to: 5 },
          field: "title",
        },
      },
    ],
    [
      "attachments.size",
      {
        kind: "unknown",
        role: "property",
        name: "size",
        at: { from: 12, to: 16 },
        receiver: {
          type: "list",
          at: { from: 0, to: 11 },
          field: "attachments",
        },
      },
    ],
    [
      'creators.lastName == "Smith"',
      {
        kind: "unknown",
        role: "property",
        name: "lastName",
        at: { from: 9, to: 17 },
        receiver: {
          type: "list",
          at: { from: 0, to: 8 },
          field: "creators",
        },
      },
    ],
    [
      'creators.some(name == "Smith")',
      {
        kind: "unknown",
        role: "method",
        name: "some",
        at: { from: 9, to: 13 },
        receiver: {
          type: "list",
          at: { from: 0, to: 8 },
          field: "creators",
        },
      },
    ],
  ] as const)("states the unknown name in %s as facts", (expression, fault) => {
    expect(problem(expression)).toEqual(fault);
  });

  it.each([
    ["/(unclosed/", ["unterminated-group"]],
    ["/a/igi", ["duplicate-flag", "i"]],
    ["/a/uv", ["flags"]],
    ["/[/", ["unterminated-class"]],
    ["/a)/", ["unmatched-close"]],
    ["/+/", ["nothing-to-repeat"]],
  ] as const)("keeps the parser cause for %s", (literal, cause) => {
    expect(problem(`${literal}.matches(title)`)).toMatchObject({
      kind: "plain",
      reason: ["invalid-regexp", literal, cause],
    });
  });

  it.each([
    ["", "invalid-filter", [0, 0]],
    ["   ", "invalid-filter", [3, 3]],
    [
      `${"(".repeat(299)}key == "A"${")".repeat(299)}`,
      "invalid-filter",
      [299, 309],
    ],
    ['title == "a', "invalid-filter", [11, 11]],
    ["title ==", "invalid-filter", [8, 8]],
    ["title.contains(/ab/)", "wrong-argument-type", [15, 19]],
    [`title.contains("${"a".repeat(257)}")`, "wrong-argument-type", [15, 274]],
    [`title.icontains("${"ß".repeat(129)}")`, "wrong-argument-type", [16, 147]],
    ["(title)(1)", "invalid-filter", [0, 7]],
    ["custom[mood]", "invalid-filter", [7, 11]],
    ['noSuchFunction("a")', "unknown-function", [0, 14]],
    ['title.noSuchMethod("a")', "unknown-function", [6, 18]],
    ['title.startswith("a")', "unknown-function", [6, 16]],
    ['tags.startsWith("a")', "unknown-function", [5, 15]],
    ["title.round()", "unknown-function", [6, 11]],
    ['title.within("a")', "unknown-function", [6, 12]],
    ["title.sort()", "unknown-function", [6, 10]],
    ['title.join(",")', "unknown-function", [6, 10]],
    ["title.flat()", "unknown-function", [6, 10]],
    ["(1).slice(0)", "unknown-function", [4, 9]],
    ["dateAdded.flat()", "unknown-function", [10, 14]],
    ["tags.join()", "wrong-argument-count", [0, 11]],
    ["tags.join(1)", "wrong-argument-type", [10, 11]],
    ["tags.slice()", "wrong-argument-count", [0, 12]],
    ["tags.slice(0, 1, 2)", "wrong-argument-count", [0, 19]],
    ['tags.slice("0")', "wrong-argument-type", [11, 14]],
    ["tags.slice(0, tags)", "wrong-argument-type", [14, 18]],
    ["tags.sort(1)", "wrong-argument-count", [0, 12]],
    ["tags.unique(1)", "wrong-argument-count", [0, 14]],
    ["tags.flat(1)", "wrong-argument-count", [0, 12]],
    ["tags.reverse(1)", "wrong-argument-count", [0, 15]],
    ["tags.filter(noSuchFunction(value))", "unknown-function", [12, 26]],
    ["[].map(value.noSuchMethod())", "unknown-function", [13, 25]],
    ["[].reduce(acc.lenght, 0)", "unknown-property", [14, 20]],
    ["tags.filter(index.lower())", "unknown-function", [18, 23]],
    ["tags.filter(value.startsWith(index))", "wrong-argument-type", [29, 34]],
    ["tags.map(value.contains())", "wrong-argument-count", [9, 25]],
    ["tags.filter()", "wrong-argument-count", [0, 13]],
    ["tags.map(value, 1)", "wrong-argument-count", [0, 18]],
    ["tags.reduce(acc)", "wrong-argument-count", [0, 16]],
    ["tags.reduce(acc, 0, 1)", "wrong-argument-count", [0, 22]],
    ["title.filter(value)", "unknown-function", [6, 12]],
    ["(1).map(value)", "unknown-function", [4, 7]],
    ["dateAdded.map(value)", "unknown-function", [10, 13]],
    ["value.filter(value)", "unknown-function", [6, 12]],
    ["title.number()", "unknown-function", [6, 12]],
    ['contains(title, "a")', "unknown-function", [0, 8]],
    ["title.startsWith()", "wrong-argument-count", [0, 18]],
    ['title.startsWith("a", "b")', "wrong-argument-count", [0, 26]],
    ["title.lower(1)", "wrong-argument-count", [0, 14]],
    ["number()", "wrong-argument-count", [0, 8]],
    ["number(1, 2)", "wrong-argument-count", [0, 12]],
    ["if(true)", "wrong-argument-count", [0, 8]],
    ["if(true, 1, 2, 3)", "wrong-argument-count", [0, 17]],
    ["(1).round(1, 2)", "wrong-argument-count", [0, 15]],
    ["tags[0].lower(1)", "wrong-argument-count", [0, 16]],
    ["title.startsWith(1)", "wrong-argument-type", [17, 18]],
    ["title.contains(true)", "wrong-argument-type", [15, 19]],
    ["title.icontains(1)", "wrong-argument-type", [16, 17]],
    ['title.containsAny("a", 2)', "wrong-argument-type", [23, 24]],
    ['title.endsWith(["a"])', "wrong-argument-type", [15, 20]],
    ['min(1, "2")', "wrong-argument-type", [7, 10]],
    ['(1.5).round("2")', "wrong-argument-type", [12, 15]],
    ["title.isType(1)", "wrong-argument-type", [13, 14]],
    ['title.isType("strng")', "wrong-argument-type", [13, 20]],
    ["collections.within(1)", "wrong-argument-type", [19, 20]],
    ["title.startsWith(tags)", "wrong-argument-type", [17, 21]],
    ["tags[0].startsWith(1)", "wrong-argument-type", [19, 20]],
    ["title.lenght", "unknown-property", [6, 12]],
    ["title.Length", "unknown-property", [6, 12]],
    ["attachments.size", "unknown-property", [12, 16]],
    ["(1).length", "unknown-property", [4, 10]],
    ["date(5)", "wrong-argument-type", [5, 6]],
    ["date(tags)", "wrong-argument-type", [5, 9]],
    ['duration(["1d"])', "wrong-argument-type", [9, 15]],
    ["now(1)", "wrong-argument-count", [0, 6]],
    ['today("UTC")', "wrong-argument-count", [0, 12]],
    ["date()", "wrong-argument-count", [0, 6]],
    ["dateAdded.format()", "wrong-argument-count", [0, 18]],
    ["dateAdded.format(1)", "wrong-argument-type", [17, 18]],
    ["dateAdded.relative(1)", "wrong-argument-count", [0, 21]],
    ["dateAdded.lower()", "unknown-function", [10, 15]],
    ["title.relative()", "unknown-function", [6, 14]],
    ['duration("1d").date()', "unknown-function", [15, 19]],
    ["date.length", "unknown-property", [5, 11]],
    ["title.year", "unknown-property", [6, 10]],
    ['duration("1d").days', "unknown-property", [15, 19]],
    ['(now() - duration("1d")).length', "unknown-property", [25, 31]],
    ["tags.trim()", "unknown-function", [5, 9]],
    ["(1).title()", "unknown-function", [4, 9]],
    ["attachments.repeat(2)", "unknown-function", [12, 18]],
    ["dateAdded.reverse()", "unknown-function", [10, 17]],
    ["dateAdded.slice(0)", "unknown-function", [10, 15]],
    ['tags.replace("a", "b")', "unknown-function", [5, 12]],
    ['tags.split(":")', "unknown-function", [5, 10]],
    ["title.toFixed(1)", "unknown-function", [6, 13]],
    ["title.trim(1)", "wrong-argument-count", [0, 13]],
    ["title.title(1)", "wrong-argument-count", [0, 14]],
    ["title.repeat()", "wrong-argument-count", [0, 14]],
    ['title.repeat("2")', "wrong-argument-type", [13, 16]],
    ["title.reverse(1)", "wrong-argument-count", [0, 16]],
    ["title.slice()", "wrong-argument-count", [0, 13]],
    ["title.slice(0, 1, 2)", "wrong-argument-count", [0, 20]],
    ['title.slice("0")', "wrong-argument-type", [12, 15]],
    ['title.slice(0, "1")', "wrong-argument-type", [15, 18]],
    ['title.replace("a")', "wrong-argument-count", [0, 18]],
    ['title.replace(1, "a")', "wrong-argument-type", [14, 15]],
    ['title.replace("a", 1)', "wrong-argument-type", [19, 20]],
    ["title.split()", "wrong-argument-count", [0, 13]],
    ["title.split(1)", "wrong-argument-type", [12, 13]],
    ['title.split(":", "2")', "wrong-argument-type", [17, 20]],
    ["(1).toFixed()", "wrong-argument-count", [0, 13]],
    ['(1).toFixed("1")', "wrong-argument-type", [12, 15]],
    ["title.isTruthy(1)", "wrong-argument-count", [0, 17]],
    ["list()", "wrong-argument-count", [0, 6]],
    ["list(1, 2)", "wrong-argument-count", [0, 10]],
    ["title.list()", "unknown-function", [6, 10]],
    ["/(/.matches(title)", "invalid-filter", [0, 3]],
    ["title == /[/", "invalid-filter", [9, 12]],
    ["/a/gg.matches(title)", "invalid-filter", [0, 5]],
    ["/a/x.matches(title)", "invalid-filter", [3, 4]],
    ["/a/uv.matches(title)", "invalid-filter", [0, 5]],
    ["/\\p{Letter/u.matches(title)", "invalid-filter", [0, 12]],
    ["/(a)\\1/.matches(title)", "unsupported-regexp", [0, 7]],
    ["/a/v.matches(title)", "unsupported-regexp", [0, 4]],
    ['title.replace(/a(?=b)/g, "")', "unsupported-regexp", [14, 23]],
    ["title.startsWith(/a/)", "wrong-argument-type", [17, 20]],
    ["title.endsWith(/a/)", "wrong-argument-type", [15, 18]],
    ['title.containsAny("a", /b/)', "wrong-argument-type", [23, 26]],
    ["tags.join(/a/)", "wrong-argument-type", [10, 13]],
    ["/a/.matches(1)", "wrong-argument-type", [12, 13]],
    ["/a/.matches(tags)", "wrong-argument-type", [12, 16]],
    ["/a/.matches(/b/)", "wrong-argument-type", [12, 15]],
    ["/a/.matches()", "wrong-argument-count", [0, 13]],
    ['/a/.matches("a", "b")', "wrong-argument-count", [0, 21]],
    ["title.matches(/a/)", "unknown-function", [6, 13]],
    ["tags.matches(/a/)", "unknown-function", [5, 12]],
    ["/a/.isEmpty()", "unknown-function", [4, 11]],
    ["/a/.lower()", "unknown-function", [4, 9]],
    ["/a/.sort()", "unknown-function", [4, 8]],
    ["/a/.length", "unknown-property", [4, 10]],
    ["title.replace(/a/)", "wrong-argument-count", [0, 18]],
    ["title.replace(/a/, /b/)", "wrong-argument-type", [19, 22]],
    ['title.split(/a/, "2")', "wrong-argument-type", [17, 20]],
    ["list == 1", "unknown-field", [0, 4]],
    ["custom", "unfilterable-field", [0, 6]],
    ["custom.isEmpty()", "unfilterable-field", [0, 6]],
    ["min == 1", "unknown-field", [0, 3]],
    ['if == "a"', "unknown-field", [0, 2]],
    ["firstAuthor.surname", "unknown-property", [12, 19]],
  ] as const)("rejects %j with %s at %j", (expression, code, [from, to]) => {
    const fault = problem(expression);
    expect(codeOfFault(fault, ITEMS)).toBe(code);
    expect(fault.kind === "syntax" ? fault.fault : fault.at).toMatchObject({
      from,
      to,
    });
  });

  it.each([
    [
      "nested parentheses",
      (n: number) => `${"(".repeat(n)}key == "A"${")".repeat(n)}`,
    ],
    [
      "nested calls",
      (n: number) => `${"if(".repeat(n)}true${", true, false)".repeat(n)}`,
    ],
    [
      "nested lists",
      (n: number) => `tags.contains(${"[".repeat(n)}1${"]".repeat(n)})`,
    ],
    ["a chain of not", (n: number) => `${"!".repeat(n)}true`],
  ])(
    "plans %s up to the depth limit and refuses deeper ones, also past the stack of the parser",
    (_shape, nest) => {
      expect(planFilter(nest(150))).toHaveProperty("root");
      for (const depth of [400, 2_000, 5_000])
        expect(codeOfFault(problem(nest(depth)), ITEMS)).toBe("invalid-filter");
    },
  );

  it.each([
    ["false && noSuchFunction()", "unknown-function"],
    ["true || title.startsWith(1)", "wrong-argument-type"],
    ["if(true, 1, title.startsWith())", "wrong-argument-count"],
    ["if(false, title.lenght, 1)", "unknown-property"],
    ["if(true, 1, custom)", "unfilterable-field"],
    ["if(true, now(), date(1))", "wrong-argument-type"],
    ['if(false, title.isType("strng"), true)', "wrong-argument-type"],
    ["true || title.contains(/a/)", "wrong-argument-type"],
    ["[1, noSuchFunction()].length", "unknown-function"],
  ] as const)("rejects the dead branch of %j with %s", (expression, code) => {
    expect(codeOfFault(problem(expression), ITEMS)).toBe(code);
  });

  it.each([
    'tags[0].contains("a")',
    'if(attachments, title, tags).contains("a")',
    "title.startsWith(tags[0])",
    "title.startsWith(null)",
    "title.startsWith(publisher)",
    "null.isEmpty()",
    "null.lower()",
    "null.isTruthy()",
    "/a/.matches(tags[0])",
    "/a/.matches(publisher)",
    'title.replace(/a/, "b")',
    "title.split(/a/, 2)",
    'tags[0].replace(/a/, "b")',
    "if(attachments, /a/, title).matches(title)",
    "/\\//.matches(title)",
    "/a/dgimsuy.matches(title)",
    "tags[0].trim()",
    'title.split(":")[0].trim()',
    'list(tags[0]).contains("a")',
    "list(publisher).isEmpty()",
    "min(number(volume), 3)",
    "tags[0].sort()",
    'if(attachments, title, tags).join(",")',
    "tags.sort().unique().reverse().slice(0, 1).flat().length",
    '(now() - duration("1d")).format("YYYY")',
    '(duration("1d") + today()).relative()',
    "date.date().year",
    'date(title).format("YYYY")',
  ])("accepts %j", (expression) => {
    expect(() => plan(expression)).not.toThrow();
  });
});

describe("names", () => {
  it("resolves a bare built-in name to the built-in field, also when a custom field has that name", () => {
    const chapter = item({
      fields: { title: "Built-in", publicationTitle: "Handbook" },
      custom: { title: "Custom", publicationTitle: "Mine" },
    });

    expect(valueOf("title", chapter)).toBe("Built-in");
    expect(valueOf('custom["title"]', chapter)).toBe("Custom");
    expect(valueOf("publicationTitle", chapter)).toBe("Handbook");
    expect(valueOf('custom["publicationTitle"]', chapter)).toBe("Mine");
    expect(valueOf("custom.title", chapter)).toBe("Custom");
  });

  it("reads a name outside the built-in names as a custom field for the source to check", () => {
    expect(plan('mood == "calm"').customFields).toEqual([
      { from: 0, to: 4, name: "mood", bare: true },
    ]);
    expect(plan('custom["review.status"] == "done"').customFields).toEqual([
      { from: 0, to: 23, name: "review.status", bare: false },
    ]);
    expect(plan('Title == "a"').customFields).toMatchObject([
      { name: "Title", bare: true },
    ]);
    expect(plan('title == "a"').customFields).toEqual([]);
  });

  it.each([
    ["mood", true],
    ["Title", true],
    ["my_field$2", true],
    ["étude", true],
    ["title", false],
    ["publicationTitle", false],
    ["bookTitle", false],
    ["date", false],
    ["dateAdded", false],
    ["itemType", false],
    ["key", false],
    ["tags", false],
    ["collections", false],
    ["creators", false],
    ["attachments", false],
    ["custom", false],
    ["number", false],
    ["if", false],
    ["min", false],
    ["list", false],
    ["hasTag", false],
    ["match", false],
    ["null", false],
    ["true", false],
    ["false", false],
    ["review.status", false],
    ["my field", false],
    ["2fast", false],
    ['say "hi"', false],
    ["a[0]", false],
    ["back\\slash", false],
    ["", false],
    [" mood", false],
  ])("gives the custom field %j a bare form: %s", (name, expected) => {
    expect(hasBareForm(name)).toBe(expected);
  });
});

describe("hydration needs", () => {
  const needsOf = (expression: string) => plan(expression).needs;

  it("names only the fields and relations the filter reads", () => {
    expect(needsOf('itemType == "book" && key != "A"')).toEqual([{}, {}]);
    expect(needsOf('title.contains("a")')).toEqual([{ builtIn: ["title"] }]);
    expect(needsOf('tags.contains("a") || attachments')).toEqual([
      { relations: ["tags"] },
      { attachments: [] },
    ]);
    expect(needsOf('custom["review.status"] == mood')).toEqual([
      { custom: ["review.status"] },
      { custom: ["mood"] },
    ]);
    expect(needsOf("true")).toEqual([]);
  });

  it("names a field in a branch that never runs", () => {
    expect(needsOf('false && collections.within("a")')).toEqual([
      { relations: ["collections"] },
    ]);
  });
});

it.each([
  ['tags == "bulk"', false, false],
  ['tags != "bulk"', true, true],
  ['date.year == "2019"', false, false],
  ['dateAdded > "2020-01-01"', error("wrong-operand-type"), false],
  ['number("bad") == date("bad")', false, undefined],
  ['number("bad") != date("bad")', true, undefined],
  ['number("bad") > date("bad")', error("unparseable-text"), false],
  ['tags[0] == "bulk"', false, undefined],
  ["date.year == null", true, undefined],
  ['"a" == "b"', false, undefined],
  ['if(true, 1, "x") == "x"', false, undefined],
] as const)(
  "warns only on a proven constant comparison: %s",
  (text, value, warning) => {
    const planned = plan(text);
    expect(evaluate(planned.root, ARTICLE, CLOCK)).toEqual(value);
    expect(planned.warnings).toMatchObject(
      warning === undefined ? [] : [{ kind: "constant", value: warning }],
    );
  },
);

it("keeps the Error Value of a warned ordering inside a larger expression", () => {
  const planned = plan('(number("bad") > date("bad")) == null');
  expect(evaluate(planned.root, ARTICLE, CLOCK)).toBe(false);
  expect(planned.warnings).toEqual([
    expect.objectContaining({
      kind: "constant",
      value: false,
      operator: ">",
      left: { type: "number", at: { from: 1, to: 14 } },
      right: { type: "date", at: { from: 17, to: 28 } },
    }),
  ]);
});

it.each([
  ["attachments.map(value.annotations.map(index))", [[0, 1], [0]]],
  [
    "attachments.map(value.annotations.filter(index == 0).length + index)",
    [1, 2],
  ],
  [
    'attachments.filter(index == 1 && value.annotations.filter(index == 0 && value.sortIndex == "second").length > 0).map(value.key)',
    ["PDFSECOND"],
  ],
] as const)(
  "binds record values and indexes at each level: %s",
  (expression, expected) => {
    const source: QueryItem = {
      ...ARTICLE,
      attachments: ["PDFFIRST", "PDFSECOND"].map((key, index) => ({
        ...ARTICLE.attachments![0]!,
        scan: { ...ARTICLE.attachments![0]!.scan, key, itemID: index + 2 },
        annotations: Array.from(
          { length: index === 0 ? 2 : 1 },
          (_, position) => ({
            scan: {
              ...ARTICLE.scan,
              itemID: index * 2 + position + 10,
              itemType: "annotation",
              key: `MARK${index}${position}`,
              libraryID: 1,
              parent: ARTICLE.scan,
              attachmentID: index + 2,
              attachmentKey: key,
              attachmentDateAdded: ARTICLE.scan.dateAdded,
              attachmentDateModified: ARTICLE.scan.dateModified,
              attachmentLastRead: null,
              sortIndex: index === 0 ? "first" : "second",
            },
            annotation: {},
            parent: ARTICLE,
            groupID: null,
          }),
        ),
      })),
    };
    expect(valueOf(expression, source)).toEqual(expected);
  },
);

describe("literal arguments", () => {
  const full = "é".repeat(2048);
  it("counts decoded UTF-8 bytes per argument and leaves library data alone", () => {
    expect(
      valueOf(
        `title.replace(/./, "${full}").length`,
        item({ fields: { title: "x".repeat(8192) } }),
      ),
    ).toBe(8191 + 2048);
    expect(valueOf(`"${full}".length`)).toBe(2048);
    expect(valueOf('("a".repeat((4095)) + "B").lower().length')).toBe(4096);
    expect(valueOf(`[${Array(1023).fill("/a/").join(",")},-1].length`)).toBe(
      1024,
    );
  });

  it.each([
    [`title.replace(/./, ("${full}x"))`, "replacement"],
    ['title.replace(/./, "a".repeat(((4097))))', "replacement"],
    [`("${full}" + "x").lower()`, "lower"],
    ['"a".repeat(4097).lower()', "lower"],
    [`[${Array(600).fill("-1234567").join(",")}].length`, "expression"],
    [`[${Array(1024).fill("/a/").join(",")}].length`, "expression"],
    [`[${Array(820).fill("(/a/i)").join(",")}].length`, "expression"],
    ['title.replace(/./, "$<".repeat(500).repeat(1000))', "replacement"],
    [`title.replace(/${"a".repeat(4097)}/, "")`, "pattern"],
    [
      `creators.named(${Array.from({ length: 17 }, () => JSON.stringify("a".repeat(256))).join(",")})`,
      "names",
    ],
    [`["${full}", ["x"]].contains(key)`, "contains"],
    ['["a ".repeat(1000).repeat(50) + "z"].named("z")', "named"],
    [`"${full}x".lower()`, "lower"],
    [`title.replace(/./, "${full}" + "z")`, "replacement"],
  ])("names the argument at the byte limit (case %#)", (expression, name) => {
    const failure = problem(expression);
    expect(failure).toMatchObject({ kind: "plain", code: "invalid-filter" });
    if (failure.kind !== "plain") throw new Error(failure.kind);
    expect(failure.reason).toEqual(["literal", expect.stringContaining(name)]);
  });
  it("rejects the old 200,000-key list before it makes the membership index", () => {
    const keys = Array.from({ length: 200_000 }, (_, i) => `K${i}`);
    expect(problem(`${JSON.stringify(keys)}.contains(volume)`)).toMatchObject({
      code: "invalid-filter",
    });
  });
});
