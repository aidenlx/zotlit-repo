import type { CitableItem } from "#queries/citable-items.ts";

import { dynamicRegExp, regex } from "@zotlit/config/regex";

import { lettersOf, yearOf } from "./cited-work.ts";
import type { PaperText } from "./paper-text.ts";
import { lineIndexAt } from "./paper-text.ts";
import type { Range } from "./reference-number.ts";

const ACCENT = /[\p{M}\u{a8}\u{b4}\u{b8}\u{2c6}\u{2dc}\u{ad}]/u;
const LETTERS_WITH_NO_ACCENT_MARK: ReadonlyMap<string, string> = new Map([
  ["ı", "i"],
  ["ø", "o"],
  ["Ø", "O"],
  ["ł", "l"],
  ["Ł", "L"],
  ["\u{2010}", "-"],
  ["\u{2011}", "-"],
  ["‘", "'"],
  ["’", "'"],
  ["ʼ", "'"],
]);

/** The text with no accents, and the offset of each of its letters. A PDF can print "Türk" as "T ̈urk". */
function unaccented(text: string): { text: string; offsets: number[] } {
  const letters: string[] = [];
  const offsets: number[] = [];
  let offset = 0;
  for (const character of text) {
    const next = text[offset + character.length] ?? "";
    const isGap = character === " " && ACCENT.test(next);
    if (!isGap && !ACCENT.test(character))
      for (const letter of character.normalize("NFKD"))
        if (!ACCENT.test(letter)) {
          const plain = LETTERS_WITH_NO_ACCENT_MARK.get(letter) ?? letter;
          letters.push(plain);
          for (let unit = 0; unit < plain.length; unit++) offsets.push(offset);
        }
    offset += character.length;
  }
  return { text: letters.join(""), offsets };
}

const NAME_PATTERN = "a name of the item, in any case of its letters";

/** In any case, because a PDF can print small capitals as small letters or as capitals. */
const nameSource = (name: string): string =>
  unaccented(name)
    .text.trim()
    .split(/[\s-]+/u)
    .map((word) =>
      Array.from(word, (letter) =>
        /\p{L}/u.test(letter)
          ? `[${letter.toLowerCase()}${letter.toUpperCase()}]`
          : RegExp.escape(letter),
      ).join(""),
    )
    .join("[\\s-]*");

/** "van der Berg" can be printed as "Berg". */
function printedForms(name: string): string[] {
  const last = name.split(/\s+/u).at(-1)!;
  return last !== name && last.length > 3 ? [name, last] : [name];
}

const LONGEST_NAME = 60;
const YEAR = /(?<![\d/.:-])(?:1[89]|20)\d\d[a-z]?(?!\d)/gu;
const CHARACTERS_OF_AUTHORS = 700;
const CHARACTERS_AFTER_TITLE = 200;
const NEAR_YEARS = 3;

/** What the reference list prints, which can differ from the item. */
interface PrintedReference {
  readonly start: number;
  readonly authors: readonly string[];
  readonly hasMoreAuthors: boolean;
  /** "2019a" */
  readonly year: string;
}

function printedReference(
  { text }: PaperText,
  { start, end }: Range,
  item: CitableItem,
): PrintedReference | null {
  const from = Math.max(0, start - CHARACTERS_OF_AUTHORS);
  const near = unaccented(text.slice(from, end + CHARACTERS_AFTER_TITLE));
  const offsetOf = (at: number) => from + near.offsets[at]!;
  const names = item.creators
    .map(({ lastName }) => lastName.trim())
    .filter(({ length }) => length > 1);
  if (names.length === 0) return null;
  for (const form of printedForms(names[0]!)) {
    const name = near.text
      .matchAll(
        dynamicRegExp(
          NAME_PATTERN,
          `(?<!\\p{L})${nameSource(form)}(?!\\p{L})`,
          "gu",
        ),
      )
      .filter(({ index }) => offsetOf(index) <= start + 2)
      .toArray()
      .at(-1);
    if (name === undefined) continue;
    const years = near.text
      .matchAll(YEAR)
      .filter(({ index }) => index > name.index)
      .map(({ 0: found, index }) => ({
        year: found,
        at: index,
        start: offsetOf(index),
        distance: Math.abs(Number(found.slice(0, 4)) - yearOf(item)),
      }))
      .toArray();
    const year =
      years.findLast((found) => found.start < start) ??
      years
        .filter(({ distance }) => distance <= NEAR_YEARS)
        .toSorted((a, b) => a.distance - b.distance)[0];
    if (year === undefined) continue;
    const lead = lettersOf(
      near.text
        .slice(name.index, year.at)
        .slice(
          0,
          Math.max(
            0,
            near.offsets.findIndex((_, at) => offsetOf(at) >= start) -
              name.index,
          ),
        ),
    );
    const authors = names.filter(
      (other, at) => at === 0 || lead.includes(lettersOf(other)),
    );
    return {
      start: offsetOf(name.index),
      authors,
      hasMoreAuthors: authors.length > 2 || /etal|\.\.\.|…/u.test(lead),
      year: year.year,
    };
  }
  return null;
}

const HEADING =
  /^\W*(?:\d+\.?\s*)?(?:references?(?:\s+cited|\s+and\s+notes)?|bibliography|works\s+cited|literature(?:\s+cited)?)\W*$/iu;
const PAGES_OF_LIST = 25;

/** The heading of the reference list, else the start of the page. */
function listStart(paper: PaperText, reference: number): number {
  const line = lineIndexAt(paper, reference);
  const { pageIndex } = paper.lines[line]!;
  const heading = paper.lines
    .slice(0, line + 1)
    .findLast(
      ({ facts, pageIndex: page }) =>
        pageIndex - page <= PAGES_OF_LIST &&
        facts.text.length < 40 &&
        HEADING.test(facts.text),
    );
  return heading?.start ?? paper.pageStarts[pageIndex]!;
}

/** Another reference with the same first author and year: "Marsh et al. 2017" can be each of the two. */
function hasTwin(
  { text, lines }: PaperText,
  { start, authors, year }: PrintedReference,
  list: Range,
): boolean {
  const pattern = dynamicRegExp(
    NAME_PATTERN,
    `^\\W{0,3}${nameSource(authors[0]!)}(?!\\p{L}),?\\s+(?!et\\s+al|and\\s)\\p{L}`,
    "u",
  );
  return lines.some((line) => {
    if (line.start < list.start) return false;
    const isOwn = line.start <= start && line.end > start;
    if (isOwn) return false;
    const name = unaccented(text.slice(line.start, line.start + LONGEST_NAME));
    if (!pattern.test(name.text)) return false;
    const [first] = text
      .slice(line.start, line.start + CHARACTERS_OF_AUTHORS)
      .matchAll(YEAR);
    return first?.[0] === year;
  });
}

const PARTICLE =
  "(?:van|von|de|der|den|del|della|dos|da|di|la|le|el|al|ter|ten|zu)";
const NAME_WORD = "\\p{Lu}(?:\\p{L}|'(?!s\\b))*";
const NAME = `(?:${PARTICLE}[\\s-]+){0,3}${NAME_WORD}(?:(?:[\\s-]+${PARTICLE}){0,2}[\\s-]${NAME_WORD})?`;
const NAMES = regex.as(`${NAME}`, "gu");
const OTHER_AUTHORS = `(?<others>(?:\\s*(?:,\\s*(?:and|&)?|and|&|und|y|et(?!\\s+al))\\s*(?:\\p{Lu}\\.\\s*){0,3}${NAME}){0,12}?)`;
const ET_AL =
  "(?<etAl>\\s*,?\\s*(?:et\\s+al\\b\\.?|(?:and|&)\\s+(?:colleagues|others|co-?workers)))?";
const YEAR_IN_TEXT = "(?:1[89]|20)\\d\\d\\s?[a-z]?";
/** The other years of "Marsh (2017, 2019)" before this one. */
const YEARS_BEFORE = `(?:${YEAR_IN_TEXT}(?:\\s*[,;&/–-]\\s*|\\s+and\\s+)(?:[a-z]\\s*,\\s*)*)*`;

const LONGEST_MARKER = 200;
/** The letters after "2019" of "2019a, b". */
const YEAR_LETTERS = /^\s?[a-z]\b(?:\s*(?:[,;&]|and)\s*[a-z]\b)*/u;

function yearsAt(text: string, end: number): { letters: string; end: number } {
  const match = YEAR_LETTERS.exec(text.slice(end, end + 24));
  if (match === null) return { letters: "", end };
  return {
    letters: match[0].replaceAll(/and|[^a-z]/gu, ""),
    end: end + match[0].length,
  };
}

/** "Marsh and Holt (2014)", "Marsh et al., 2014": where the text cites this reference by its authors and its year. */
export function authorYearMarkers(
  paper: PaperText,
  reference: Range,
  item: CitableItem,
): Range[] {
  const printed = printedReference(paper, reference, item);
  if (printed === null) return [];
  const { text } = paper;
  const list = { start: listStart(paper, printed.start), end: reference.end };
  const year = printed.year.slice(0, 4);
  const yearLetter = printed.year.slice(4);
  const first = printedForms(printed.authors[0]!).map(nameSource).join("|");
  const others = printed.authors.slice(1).map(lettersOf);
  const isCapital = /^\p{Lu}/u.test(printed.authors[0]!);
  const pattern = dynamicRegExp<
    string,
    { names: { others: string; etAl: string | undefined } }
  >(
    NAME_PATTERN,
    `(?<!\\p{L}|\\p{L}-)(?:${first})(?!\\p{L})(?:'s?)?${OTHER_AUTHORS}${ET_AL}(?:\\s*'s?)?\\s*[,;:]?\\s*[([]?\\s*${YEARS_BEFORE}$`,
    "u",
  );
  let isAmbiguous: boolean | undefined;
  const markers: Range[] = [];
  for (
    let at = text.indexOf(year);
    at !== -1;
    at = text.indexOf(year, at + year.length)
  ) {
    if (at >= list.start && at < list.end) continue;
    const years = yearsAt(text, at + year.length);
    if (/\d/u.test(text[at + year.length] ?? "")) continue;
    if (
      yearLetter === ""
        ? years.letters !== ""
        : !years.letters.includes(yearLetter)
    )
      continue;
    const from = Math.max(0, at - LONGEST_MARKER);
    const before = unaccented(text.slice(from, at));
    const match = pattern.exec(before.text);
    if (match === null) continue;
    const { others: printedOthers, etAl } = match.groups;
    const lead = before.text.slice(Math.max(0, match.index - 12), match.index);
    // The last author of another reference: "Holt and Marsh (2014)"
    if (
      /(?:\band|&)\s*$/u.test(lead) &&
      !/(?:\)|\d[a-z]?),?\s*(?:and|&)\s*$/u.test(lead)
    )
      continue;
    const names = (printedOthers.match(NAMES) ?? []).map(lettersOf);
    if (
      !names.every(
        (name, index) =>
          others[index] !== undefined &&
          (others[index].endsWith(name) || name.endsWith(others[index])),
      )
    )
      continue;
    if (etAl === undefined) {
      if (names.length !== others.length) continue;
      if (isCapital && names.length === 0 && !/^\p{Lu}/u.test(match[0]))
        continue;
    } else {
      if (!printed.hasMoreAuthors) continue;
      if (names.length === 0) {
        isAmbiguous ??= hasTwin(paper, printed, list);
        if (isAmbiguous) continue;
      }
    }
    markers.push({
      start: from + before.offsets[match.index]!,
      end: years.end,
    });
  }
  return markers;
}
