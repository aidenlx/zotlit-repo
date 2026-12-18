import type { QueryItem } from "#fields.ts";
import type { FilterValueType } from "#filter-values.ts";

export interface WorkCase {
  readonly member:
    | `${FilterValueType | "any"}.${string}`
    | `function.${string}`
    | `operator.${string}`;
  readonly variant: string;
  readonly item: ItemInput;
  readonly filter: string;
  /** The CPU time of the load in `work-units.bench.ts` divided by `WORK_UNIT_NS`, rounded down to two digits: the load must charge at least these units. */
  readonly units: number;
}

export interface ItemInput {
  readonly title?: string;
  readonly abstractNote?: string;
  readonly extra?: string;
  readonly tags?: readonly string[];
  readonly creators?: readonly string[];
  readonly collections?: readonly string[];
}

const ITEM_KEY = "ABCD2345";

const each = (times: number, expression: string): string =>
  `key.repeat(${times / ITEM_KEY.length}).split("").map(${expression}).length < 0`;

const many = (count: number, text: (index: number) => string): string[] =>
  Array.from({ length: count }, (_, index) => text(index));

const ASCII = "a".repeat(100_000);
const NEEDLE = `${"a".repeat(255)}b`;
const WORDS = "a ".repeat(50_000);
const ACCENTED = "é".repeat(100_000);
const HAN = "中".repeat(100_000);
const STROKED = "ł".repeat(100_000);
const SPACES = " ".repeat(100_000);
const DIGITS = "1".repeat(100_000);
const EMOJI = "😀".repeat(50_000);
const DASHES = "—".repeat(100_000);
const MARKS = "\u{300}\u{316}".repeat(25_000);
const TIBETAN = "\u{f73}".repeat(100_000);
const SUBJOINED = "\u{f71}".repeat(100_000);
const TIBETAN_U = "\u{f75}".repeat(100_000);
const TIBETAN_I = "\u{f81}".repeat(100_000);
const UNORDERED_ACCENTS = "\u{591}\u{5a0}".repeat(50_000);
const LIGATURE = "\u{fdfa}".repeat(100_000);
const KIRAT_RAI = "\u{16d67}".repeat(50_000);
const HANGUL = "\u{bce9}".repeat(100_000);
const PREFIXED = many(
  1000,
  (index) => `${"x".repeat(1000)}${String(index).padStart(4, "0")}`,
);
const DASHED = many(
  100,
  (index) => `—${"x".repeat(1000)}${String(index).padStart(4, "0")}`,
);
const DAYS = many(1000, (index) =>
  Temporal.PlainDate.from("2000-01-01").add({ days: index }).toString(),
);

const SMALL = { title: "Ecology of Éclairs", tags: ["to-read"] };
const TYPICAL = {
  tags: many(10, (index) => `topic-${index}`),
  collections: many(10, (index) => `Thesis/Chapter ${index}/Sources`),
  creators: many(10, (index) => `Ada Lovelace ${index}`),
};

export const WORK_CASES: readonly WorkCase[] = [
  {
    member: "function.number",
    variant: "digits",
    item: { title: DIGITS },
    filter: each(200, "number(title)"),
    units: 1_800_000,
  },
  {
    member: "function.number",
    variant: "spaces",
    item: { title: SPACES },
    filter: each(200, "number(title)"),
    units: 540_000,
  },
  {
    member: "function.min",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "min(index, 1, 2)"),
    units: 2_200_000,
  },
  {
    member: "function.max",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "max(index, 1, 2)"),
    units: 1_900_000,
  },
  {
    member: "function.now",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "now()"),
    units: 990_000,
  },
  {
    member: "function.today",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "today()"),
    units: 5_800_000,
  },
  {
    member: "function.date",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, 'date("2020-01-31")'),
    units: 3_000_000,
  },
  {
    member: "function.date",
    variant: "long text",
    item: { title: `2020-01-01${ASCII}` },
    filter: each(200, "date(title)"),
    units: 22_000,
  },
  {
    member: "function.duration",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, 'duration("P1DT2H")'),
    units: 3_400_000,
  },
  {
    member: "function.duration",
    variant: "long text",
    item: { title: `P1D${ASCII}` },
    filter: each(200, "duration(title)"),
    units: 35_000,
  },
  {
    member: "function.list",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "list(index)"),
    units: 1_600_000,
  },
  {
    member: "function.if",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "if(index, 1, 2)"),
    units: 1_200_000,
  },
  {
    member: "function.hasTag",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, 'hasTag("to-read")'),
    units: 2_800_000,
  },
  {
    member: "function.hasColor",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, 'hasColor("red")'),
    units: 1_900_000,
  },
  {
    member: "null.isEmpty",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "extra.isEmpty()"),
    units: 1_200_000,
  },
  {
    member: "number.isEmpty",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index.isEmpty()"),
    units: 1_100_000,
  },
  {
    member: "number.round",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index.round(2)"),
    units: 1_600_000,
  },
  {
    member: "number.ceil",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index.ceil()"),
    units: 1_200_000,
  },
  {
    member: "number.floor",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index.floor()"),
    units: 1_200_000,
  },
  {
    member: "number.abs",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index.abs()"),
    units: 1_200_000,
  },
  {
    member: "number.toFixed",
    variant: "100 digits",
    item: SMALL,
    filter: each(80_000, "index.toFixed(100)"),
    units: 4_800_000,
  },
  {
    member: "string.isEmpty",
    variant: "100k",
    item: { title: ASCII },
    filter: each(800, "title.isEmpty()"),
    units: 12_000,
  },
  {
    member: "string.lower",
    variant: "ASCII",
    item: { title: ASCII },
    filter: each(200, "title.lower()"),
    units: 130_000,
  },
  {
    member: "string.lower",
    variant: "é",
    item: { title: ACCENTED },
    filter: each(200, "title.lower()"),
    units: 390_000,
  },
  {
    member: "string.lower",
    variant: "Han",
    item: { title: HAN },
    filter: each(200, "title.lower()"),
    units: 1_200_000,
  },
  {
    member: "string.fold",
    variant: "ASCII",
    item: { title: ASCII },
    filter: each(200, "title.fold()"),
    units: 780_000,
  },
  {
    member: "string.fold",
    variant: "one é",
    item: { title: `${ASCII}é` },
    filter: each(200, "title.fold()"),
    units: 10_000_000,
  },
  {
    member: "string.fold",
    variant: "é",
    item: { title: ACCENTED },
    filter: each(48, "title.fold()"),
    units: 5_900_000,
  },
  {
    member: "string.fold",
    variant: "Han",
    item: { title: HAN },
    filter: each(48, "title.fold()"),
    units: 12_000_000,
  },
  {
    member: "string.fold",
    variant: "ł",
    item: { title: STROKED },
    filter: each(48, "title.fold()"),
    units: 15_000_000,
  },
  {
    member: "string.startsWith",
    variant: "equal 100k",
    item: { title: ASCII, abstractNote: ASCII },
    filter: each(800, "title.startsWith(abstractNote)"),
    units: 4_600_000,
  },
  {
    member: "string.endsWith",
    variant: "equal 100k",
    item: { title: ASCII, abstractNote: ASCII },
    filter: each(800, "title.endsWith(abstractNote)"),
    units: 2_600_000,
  },
  {
    member: "string.contains",
    variant: "a*b needle",
    item: { title: ASCII, abstractNote: NEEDLE },
    filter: each(800, "title.contains(abstractNote)"),
    units: 2_600_000,
  },
  ...(
    [
      ["Tibetan vowel signs", TIBETAN, 2_100_000],
      ["Hebrew accents of two classes", UNORDERED_ACCENTS, 1_000_000],
      ["U+FDFA", LIGATURE, 7_400_000],
      ["U+16D67", KIRAT_RAI, 700_000],
      ["Hangul syllables", HANGUL, 1_600_000],
    ] as const
  ).map(
    ([variant, title, units]): WorkCase => ({
      member: "string.fold",
      variant,
      item: { title },
      filter: each(8, "title.fold()"),
      units,
    }),
  ),
  ...(
    [
      ["Tibetan vowel signs", TIBETAN, 2_100_000],
      ["U+FDFA", LIGATURE, 7_400_000],
    ] as const
  ).map(
    ([variant, title, units]): WorkCase => ({
      member: "string.icontains",
      variant,
      item: { title },
      filter: each(8, 'title.icontains("zz")'),
      units,
    }),
  ),
  {
    member: "string.icontains",
    variant: "ASCII",
    item: { title: ASCII },
    filter: each(200, 'title.icontains("zz")'),
    units: 780_000,
  },
  {
    member: "string.icontains",
    variant: "é",
    item: { title: ACCENTED },
    filter: each(48, 'title.icontains("zz")'),
    units: 5_600_000,
  },
  {
    member: "string.icontains",
    variant: "Han",
    item: { title: HAN },
    filter: each(48, 'title.icontains("zz")'),
    units: 12_000_000,
  },
  {
    member: "string.icontains",
    variant: "Han needle",
    item: { title: "zz", abstractNote: HAN },
    filter: each(48, "title.icontains(abstractNote)"),
    units: 12_000_000,
  },
  {
    member: "string.containsAny",
    variant: "a*b needles",
    item: { title: ASCII, abstractNote: NEEDLE },
    filter: each(200, "title.containsAny(abstractNote, abstractNote, abstractNote, abstractNote)"),
    units: 2_600_000,
  },
  {
    member: "string.containsAll",
    variant: "a*b needles",
    item: { title: ASCII, abstractNote: NEEDLE },
    filter: each(200, 'title.containsAll("a", "a", "a", abstractNote)'),
    units: 650_000,
  },
  {
    member: "string.trim",
    variant: "spaces",
    item: { title: SPACES },
    filter: each(200, "title.trim()"),
    units: 350_000,
  },
  {
    member: "string.title",
    variant: "words",
    item: { title: WORDS },
    filter: each(16, "title.title()"),
    units: 5_200_000,
  },
  {
    member: "string.title",
    variant: "ASCII",
    item: { title: ASCII },
    filter: each(200, "title.title()"),
    units: 450_000,
  },
  {
    member: "string.title",
    variant: "Han",
    item: { title: HAN },
    filter: each(200, "title.title()"),
    units: 1_900_000,
  },
  {
    member: "string.repeat",
    variant: "100k",
    item: { title: "a".repeat(100) },
    filter: each(800, "title.repeat(1000)"),
    units: 20_000,
  },
  {
    member: "string.reverse",
    variant: "ASCII",
    item: { title: ASCII },
    filter: each(48, "title.reverse()"),
    units: 2_700_000,
  },
  {
    member: "string.reverse",
    variant: "emoji",
    item: { title: EMOJI },
    filter: each(48, "title.reverse()"),
    units: 2_600_000,
  },
  {
    member: "string.slice",
    variant: "100k",
    item: { title: ASCII },
    filter: each(800, "title.slice(1)"),
    units: 20_000,
  },
  {
    member: "string.replace",
    variant: "a text, each character",
    item: { title: ASCII },
    filter: each(16, 'title.replace("a", "b")'),
    units: 4_000_000,
  },
  {
    member: "string.replace",
    variant: "empty text",
    item: { title: ASCII },
    filter: each(16, 'title.replace("", "b")'),
    units: 7_800_000,
  },
  {
    member: "string.replace",
    variant: "a regexp, each character",
    item: { title: ASCII.slice(0, 20_000) },
    filter: each(8, 'title.replace(/a/g, "b")'),
    units: 11_000_000,
  },
  {
    member: "string.replace",
    variant: "a regexp, rest of text",
    item: { title: ASCII.slice(0, 1000) },
    filter: each(8, 'title.replace(/a(?:.*!)?/g, "")'),
    units: 20_000_000,
  },
  {
    member: "string.split",
    variant: "a text",
    item: { title: ASCII },
    filter: each(48, 'title.split("a")'),
    units: 10_000_000,
  },
  {
    member: "string.split",
    variant: "empty text",
    item: { title: ASCII },
    filter: each(48, 'title.split("")'),
    units: 8_100_000,
  },
  {
    member: "string.split",
    variant: "a regexp, each character",
    item: { title: ASCII.slice(0, 20_000) },
    filter: each(8, "title.split(/a/)"),
    units: 5_100_000,
  },
  {
    member: "string.split",
    variant: "a regexp, rest of text",
    item: { title: ASCII.slice(0, 1000) },
    filter: each(8, "title.split(/a[^!]*!|a/)"),
    units: 9_000_000,
  },
  {
    member: "string.length",
    variant: "calls",
    item: { title: ASCII },
    filter: each(800, "title.length"),
    units: 41_000,
  },
  {
    member: "list.isEmpty",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "tags.isEmpty()"),
    units: 1_400_000,
  },
  {
    member: "list.length",
    variant: "typical tags",
    item: TYPICAL,
    filter: each(80_000, "tags.length"),
    units: 1_700_000,
  },
  {
    member: "list.length",
    variant: "typical collections",
    item: TYPICAL,
    filter: each(80_000, "collections.length"),
    units: 1_800_000,
  },
  {
    member: "list.length",
    variant: "typical creators",
    item: TYPICAL,
    filter: each(80_000, "creators.length"),
    units: 1_700_000,
  },
  {
    member: "list.contains",
    variant: "long texts",
    item: { title: PREFIXED.join(), abstractNote: `${"x".repeat(1000)}zzzz` },
    filter: each(48, `title.split(",").contains(abstractNote)`),
    units: 410_000,
  },
  {
    member: "list.contains",
    variant: "lists",
    item: { title: "a".repeat(10_000) },
    filter: each(800, '[title.split(""), title.split("")].contains(title.split(""))'),
    units: 60_000_000,
  },
  {
    member: "list.icontains",
    variant: "é texts",
    item: { title: many(100, () => ACCENTED.slice(0, 1000)).join() },
    filter: each(48, 'title.split(",").icontains("zz")'),
    units: 5_800_000,
  },
  {
    member: "list.containsAny",
    variant: "two long lists",
    item: { title: many(2000, (index) => `t${index}`).join(), abstractNote: many(2000, (index) => `c${index}`).join() },
    filter: each(8, 'title.split(",").containsAny(abstractNote.split(","))'),
    units: 89_000_000,
  },
  {
    member: "list.containsAll",
    variant: "two long lists",
    item: { title: many(2000, (index) => `t${index}`).join() },
    filter: each(8, 'title.split(",").containsAll(title.split(",").reverse())'),
    units: 45_000_000,
  },
  {
    member: "list.flat",
    variant: "100 lists",
    item: { title: "a".repeat(10_000) },
    filter: each(8, 'key.repeat(13).split("").map(title.split("")).flat()'),
    units: 25_000_000,
  },
  {
    member: "list.join",
    variant: "long texts",
    item: { title: PREFIXED.join() },
    filter: each(48, 'title.split(",").join(";")'),
    units: 260_000,
  },
  {
    member: "list.join",
    variant: "dates",
    item: { title: DAYS.join() },
    filter: each(8, 'title.split(",").map(date(value)).join(",")'),
    units: 730_000,
  },
  {
    member: "list.reverse",
    variant: "10k",
    item: { title: "a".repeat(10_000) },
    filter: each(8, 'title.split("").reverse()'),
    units: 140_000,
  },
  {
    member: "list.slice",
    variant: "10k",
    item: { title: "a".repeat(10_000) },
    filter: each(8, 'title.split("").slice(1)'),
    units: 140_000,
  },
  {
    member: "list.sort",
    variant: "long texts",
    item: { title: PREFIXED.join() },
    filter: each(8, 'title.split(",").sort()'),
    units: 260_000,
  },
  {
    member: "list.sort",
    variant: "texts that are not ASCII",
    item: { title: DASHED.join() },
    filter: each(8, 'title.split(",").sort()'),
    units: 430_000,
  },
  {
    member: "list.sort",
    variant: "Tibetan vowel signs",
    item: {
      title: many(100, (index) => `${TIBETAN.slice(0, 1000)}${index}`).join(),
    },
    filter: each(8, 'title.split(",").sort()'),
    units: 1_900_000,
  },
  {
    member: "list.sort",
    variant: "dates",
    item: { title: DAYS.join() },
    filter: each(8, 'title.split(",").map(date(value)).sort()'),
    units: 1_200_000,
  },
  {
    member: "list.sort",
    variant: "10k short texts",
    item: { title: "a".repeat(10_000) },
    filter: each(8, 'title.split("").map("t" + index * 7919 % 10007).sort()'),
    units: 9_300_000,
  },
  {
    member: "list.unique",
    variant: "long texts",
    item: { title: PREFIXED.join() },
    filter: each(8, 'title.split(",").unique()'),
    units: 24_000_000,
  },
  {
    member: "list.unique",
    variant: "dates",
    item: { title: DAYS.join() },
    filter: each(8, 'title.split(",").map(date(value)).unique()'),
    units: 37_000_000,
  },
  {
    member: "list.filter",
    variant: "10k",
    item: { title: "a".repeat(10_000) },
    filter: each(8, 'title.split("").filter(index)'),
    units: 1_500_000,
  },
  {
    member: "list.map",
    variant: "10k",
    item: { title: "a".repeat(10_000) },
    filter: each(8, 'title.split("").map(index)'),
    units: 1_100_000,
  },
  {
    member: "list.reduce",
    variant: "10k",
    item: { title: "a".repeat(10_000) },
    filter: each(8, 'title.split("").reduce(acc + index, 0)'),
    units: 1_600_000,
  },
  {
    member: "list.named",
    variant: "accented names",
    item: { creators: many(1000, (index) => `Ádám Kovács-Szabó ${index}`) },
    filter: each(48, 'creators.named("Posner Kovács")'),
    units: 3_700_000,
  },
  {
    member: "list.within",
    variant: "long paths",
    item: { title: PREFIXED.join() },
    filter: each(48, 'title.split(",").within("x")'),
    units: 220_000,
  },
  {
    member: "date.isEmpty",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.isEmpty()"),
    units: 2_600_000,
  },
  {
    member: "date.date",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.date()"),
    units: 7_300_000,
  },
  {
    member: "date.time",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.time()"),
    units: 8_700_000,
  },
  {
    member: "date.format",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, 'dateAdded.format("YYYY-MM-DD HH:mm:ss")'),
    units: 11_000_000,
  },
  {
    member: "date.format",
    variant: "long pattern",
    item: { title: "YYYY".repeat(25_000) },
    filter: each(48, "dateAdded.format(title)"),
    units: 8_000_000,
  },
  {
    member: "date.relative",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.relative()"),
    units: 3_900_000,
  },
  {
    member: "date.year",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.year"),
    units: 5_600_000,
  },
  {
    member: "date.month",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.month"),
    units: 6_100_000,
  },
  {
    member: "date.day",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.day"),
    units: 6_100_000,
  },
  {
    member: "date.hour",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.hour"),
    units: 5_900_000,
  },
  {
    member: "date.minute",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.minute"),
    units: 5_300_000,
  },
  {
    member: "date.second",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.second"),
    units: 5_100_000,
  },
  {
    member: "date.millisecond",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.millisecond"),
    units: 4_500_000,
  },
  {
    member: "date.timestamp",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "dateAdded.timestamp"),
    units: 5_400_000,
  },
  {
    member: "regexp.matches",
    variant: "100k",
    item: { title: ASCII },
    filter: each(48, "/a+b/.matches(title)"),
    units: 10_000,
  },
  {
    member: "regexp.matches",
    variant: "backtracking pattern",
    item: { title: `${ASCII}!` },
    filter: each(48, "/(a+)+$/.matches(title)"),
    units: 2_300_000,
  },
  {
    member: "any.toString",
    variant: "dates",
    item: { title: DAYS.join() },
    filter: each(8, 'title.split(",").map(date(value)).toString()'),
    units: 360_000,
  },
  {
    member: "any.toString",
    variant: "numbers",
    item: { title: "a".repeat(10_000) },
    filter: each(8, 'title.split("").map(index / 7).toString()'),
    units: 1_800_000,
  },
  {
    member: "any.isType",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, 'index.isType("number")'),
    units: 1_900_000,
  },
  {
    member: "any.isTruthy",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index.isTruthy()"),
    units: 1_400_000,
  },
  {
    member: "operator.==",
    variant: "texts",
    item: { title: ASCII, abstractNote: `${ASCII.slice(1)}b` },
    filter: each(800, "title == abstractNote"),
    units: 280_000,
  },
  {
    member: "operator.==",
    variant: "lists",
    item: { title: "a".repeat(10_000) },
    filter: each(48, 'title.split("") == title.split("")'),
    units: 2_200_000,
  },
  {
    member: "operator.==",
    variant: "dates",
    item: SMALL,
    filter: each(80_000, "dateAdded == today()"),
    units: 11_000_000,
  },
  {
    member: "operator.!=",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index != 3"),
    units: 1_600_000,
  },
  {
    member: "operator.<",
    variant: "texts",
    item: { title: `${ASCII}a`, abstractNote: `${ASCII}b` },
    filter: each(48, "title < abstractNote"),
    units: 130_000,
  },
  {
    member: "operator.<",
    variant: "a short text and a text that is not ASCII",
    item: { title: "b", abstractNote: DASHES },
    filter: each(48, "title < abstractNote"),
    units: 1_300_000,
  },
  {
    member: "operator.<",
    variant: "texts of marks that differ only in case",
    item: { title: `A${MARKS}`, abstractNote: `a${MARKS}` },
    filter: each(8, "title < abstractNote"),
    units: 1_000_000,
  },
  ...(
    [
      ["U+0F73", TIBETAN, 15_000_000],
      ["U+0F71", SUBJOINED, 14_000_000],
      ["U+0F75", TIBETAN_U, 15_000_000],
      ["U+0F81", TIBETAN_I, 15_000_000],
      ["Hebrew accents of two classes", UNORDERED_ACCENTS, 1_800_000],
      ["U+FDFA", LIGATURE, 6_000_000],
      ["Hangul syllables", HANGUL, 1_600_000],
    ] as const
  ).map(
    ([variant, text, units]): WorkCase => ({
      member: "operator.<",
      variant: `texts of ${variant} that differ only in case`,
      item: { title: `A${text}`, abstractNote: `a${text}` },
      filter: each(8, "title < abstractNote"),
      units,
    }),
  ),
  {
    member: "operator.<",
    variant: "dates",
    item: SMALL,
    filter: each(80_000, "dateAdded < today()"),
    units: 11_000_000,
  },
  {
    member: "operator.<=",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index <= 3"),
    units: 1_600_000,
  },
  {
    member: "operator.>",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index > 3"),
    units: 1_400_000,
  },
  {
    member: "operator.>=",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index >= 3"),
    units: 1_500_000,
  },
  {
    member: "operator.+",
    variant: "date and duration",
    item: SMALL,
    filter: each(80_000, 'dateAdded + duration("P1M")'),
    units: 13_000_000,
  },
  {
    member: "operator.+",
    variant: "texts",
    item: { title: ASCII },
    filter: each(800, "title + title"),
    units: 11_000,
  },
  {
    member: "operator.+",
    variant: "lists",
    item: { title: "a".repeat(10_000) },
    filter: each(48, 'title.split("") + title.split("")'),
    units: 2_400_000,
  },
  {
    member: "operator.-",
    variant: "date and duration",
    item: SMALL,
    filter: each(80_000, 'dateAdded - duration("P1M")'),
    units: 15_000_000,
  },
  {
    member: "operator.*",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index * 3"),
    units: 1_200_000,
  },
  {
    member: "operator./",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index / 3"),
    units: 1_500_000,
  },
  {
    member: "operator.%",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index % 3"),
    units: 1_200_000,
  },
  {
    member: "operator.&&",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index && 3"),
    units: 1_200_000,
  },
  {
    member: "operator.||",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "index || 3"),
    units: 1_300_000,
  },
  {
    member: "operator.!",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "!index"),
    units: 990_000,
  },
  {
    member: "operator.unary -",
    variant: "calls",
    item: SMALL,
    filter: each(80_000, "-index"),
    units: 1_000_000,
  },
  {
    member: "operator.[]",
    variant: "calls",
    item: { title: ASCII },
    filter: each(800, "title[5]"),
    units: 21_000,
  },
  {
    member: "string.contains",
    variant: "periodic needle",
    item: { title: "ab".repeat(50_000), abstractNote: `${"ab".repeat(127)}b` },
    filter: each(800, "title.contains(abstractNote)"),
    units: 1_300_000,
  },
  {
    member: "function.hasTag",
    variant: "typical tags",
    item: TYPICAL,
    filter: each(80_000, 'hasTag("topic-9")'),
    units: 5_400_000,
  },
  {
    member: "list.contains",
    variant: "typical tags",
    item: TYPICAL,
    filter: each(80_000, 'tags.contains("zz")'),
    units: 4_900_000,
  },
  {
    member: "list.named",
    variant: "typical creators",
    item: TYPICAL,
    filter: each(80_000, 'creators.named("Babbage")'),
    units: 15_000_000,
  },
  {
    member: "list.icontains",
    variant: "U+FDFA texts",
    item: { title: many(100, () => LIGATURE.slice(0, 1000)).join() },
    filter: each(8, 'title.split(",").icontains("zz")'),
    units: 7_200_000,
  },
  {
    member: "list.named",
    variant: "U+FDFA names",
    item: { creators: many(100, () => LIGATURE.slice(0, 1000)) },
    filter: each(8, 'creators.named("Posner")'),
    units: 15_000_000,
  },
  {
    member: "list.within",
    variant: "typical collections",
    item: TYPICAL,
    filter: each(80_000, 'collections.within("Thesis/Chapter 9")'),
    units: 5_700_000,
  },
  {
    member: "list.icontains",
    variant: "typical tags",
    item: TYPICAL,
    filter: each(80_000, 'tags.icontains("Zz")'),
    units: 5_100_000,
  },
];

export function workItem({
  title = "",
  abstractNote = "",
  extra = "",
  tags = [],
  creators = [],
  collections = [],
}: ItemInput): QueryItem {
  const instant = Temporal.Instant.from("2020-01-01T00:00:00Z").epochMilliseconds;
  return {
    groupID: null,
    scan: {
      itemID: 1,
      key: ITEM_KEY,
      itemType: "journalArticle",
      dateAdded: instant,
      dateModified: instant,
    },
    hydrated: {
      fields: new Map(Object.entries({ title, abstractNote, extra })),
      custom: new Map(),
      creators: creators.map((name) => ({
        firstName: "",
        lastName: name,
        fieldMode: 1,
        creatorType: "author",
        primary: true,
      })),
      tags: tags.map((name) => ({ name, type: 0 })),
      collections: collections.map((path) => path.split("/")),
    },
    customFieldNames: [],
    attachments: [],
  };
}
