import type { CitableItem } from "#queries/citable-items.ts";

import { dynamicRegExp } from "@zotlit/config/regex";

import { CJK, lettersOf, yearOf } from "./cited-work.ts";
import type { PaperText } from "./paper-text.ts";
import { lineIndexAt } from "./paper-text.ts";
import type { Range } from "./reference-number.ts";

/** The mark of "が" is not here: it makes another letter. */
const ACCENT = /[\u{300}-\u{36f}\u{a8}\u{b4}\u{b8}\u{2c6}\u{2dc}\u{ad}]/u;
/** The mark of "が", and the second and third letters of "김". */
const JOINS_LETTER = /[\u{3099}\u{309a}\u{1160}-\u{11ff}]/u;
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

/** A PDF can print "Türk" as "T ̈urk", and "が" as "か" and its mark. */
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
          if (JOINS_LETTER.test(plain)) {
            const last = letters.at(-1) ?? "";
            const joined = (last + plain).normalize("NFC");
            if (joined.length === last.length) {
              letters[letters.length - 1] = joined;
              continue;
            }
          }
          letters.push(plain);
          for (let unit = 0; unit < plain.length; unit++) offsets.push(offset);
        }
    offset += character.length;
  }
  return { text: letters.join(""), offsets };
}

const NAME_PATTERN = "a name of the item, in any case of its letters";
/** "根据Smith" and "Smithら" have no space at the end of the name. */
const LETTER = `(?!${CJK.source})\\p{L}`;

/** In any case, because a PDF can print small capitals as small letters or as capitals. */
const nameSource = (name: string): string =>
  unaccented(name)
    .text.trim()
    .split(/[\s-]+/u)
    .map((word) =>
      Array.from(word, (letter) => {
        const isCjk: boolean = CJK.test(letter);
        // A justified line can print "張 三".
        if (isCjk) return `${letter}\\s*`;
        return /\p{L}/u.test(letter)
          ? `[${letter.toLowerCase()}${letter.toUpperCase()}]`
          : RegExp.escape(letter);
      }).join(""),
    )
    .join("[\\s-]*");

/** "van der Berg" can be printed as "Berg". */
function printedForms(name: string): string[] {
  const last = name.split(/\s+/u).at(-1)!;
  return last !== name && last.length > 3 ? [name, last] : [name];
}

interface Author {
  /** The family name, or the full name of a Chinese, Japanese or Korean author. */
  readonly name: string;
  /** What a paper can print, as parts of a regular expression. */
  readonly forms: readonly string[];
  readonly isCjk: boolean;
}

function authorOf({
  lastName,
  firstName,
}: CitableItem["creators"][number]): Author {
  const family = lastName.trim();
  const given = firstName.trim();
  if (!CJK.test(family + given))
    return {
      name: family,
      forms: printedForms(family).map(
        (form) => `(?<!${LETTER})${nameSource(form)}(?!${LETTER})`,
      ),
      isCjk: false,
    };
  const full = `${nameSource(family)}[\\s,]*${nameSource(given)}`;
  const isHan = /^\p{sc=Han}/u.test(family);
  const start = isHan
    ? "(?<!\\p{sc=Han})"
    : "(?<![\\p{sc=Katakana}ー\\p{sc=Hangul}])";
  return {
    name: family + given,
    // "根据张三" names 张三, but "森林" does not name 林.
    forms: [
      isHan ? full : start + full,
      ...(given === "" ? [] : [start + nameSource(family)]),
    ],
    isCjk: true,
  };
}

function isNameOf(author: Author | undefined, printed: string): boolean {
  if (author === undefined) return false;
  const name = lettersOf(author.name);
  const cited = lettersOf(printed);
  return (
    name.endsWith(cited) ||
    cited.endsWith(name) ||
    (author.isCjk && name.startsWith(cited))
  );
}

const LONGEST_NAME = 60;
const YEAR = /(?<![\d/.:-])(?:1[89]|20)\d\d[a-z]?(?!\d)/gu;
const CHARACTERS_OF_AUTHORS = 700;
const CHARACTERS_AFTER_TITLE = 200;
const NEAR_YEARS = 3;

/** What the reference list prints, which can differ from the item. */
interface PrintedReference {
  readonly start: number;
  readonly authors: readonly Author[];
  readonly hasMoreAuthors: boolean;
  /** "2019a" */
  readonly year: string;
}

const MORE_AUTHORS = /etal|\.\.\.|…|(?:等|他|ほか|외|등)$/u;

function printedReference(
  { text }: PaperText,
  { start, end }: Range,
  item: CitableItem,
): PrintedReference | null {
  const from = Math.max(0, start - CHARACTERS_OF_AUTHORS);
  const near = unaccented(text.slice(from, end + CHARACTERS_AFTER_TITLE));
  const offsetOf = (at: number) => from + near.offsets[at]!;
  const names = item.creators
    .map(authorOf)
    .filter(({ name }) => name.length > 1);
  if (names.length === 0) return null;
  for (const form of names[0]!.forms) {
    const name = near.text
      .matchAll(dynamicRegExp(NAME_PATTERN, form, "gu"))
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
      (other, at) => at === 0 || lead.includes(lettersOf(other.name)),
    );
    return {
      start: offsetOf(name.index),
      authors,
      hasMoreAuthors:
        authors.length > 2 || MORE_AUTHORS.test(lead.normalize("NFC")),
      year: year.year,
    };
  }
  return null;
}

const HEADING =
  /^\W*(?:\d+\.?\s*)?(?:references?(?:\s+cited|\s+and\s+notes)?|bibliography|works\s+cited|literature(?:\s+cited)?)\W*$/iu;
/** Its spaces are gone. "参考文献(References)" is one heading. */
const CJK_HEADING =
  /^[^\p{L}]*(?:主要)?(?:(?:(?:参考|參考|引用)[・·及]?){0,2}(?:文献|文獻)|(?:参考|參考)(?:资料|資料|书目|書目)|(?:참고|인용)?문헌|참고자료)[^\p{L}]*(?:references?[^\p{L}]*)?$/iu;
const PAGES_OF_LIST = 25;

function listStart(paper: PaperText, reference: number): number {
  const line = lineIndexAt(paper, reference);
  const { pageIndex } = paper.lines[line]!;
  const heading = paper.lines
    .slice(0, line + 1)
    .findLast(
      ({ facts, pageIndex: page }) =>
        pageIndex - page <= PAGES_OF_LIST &&
        facts.text.length < 40 &&
        (HEADING.test(facts.text) ||
          CJK_HEADING.test(facts.text.replaceAll(/\s/gu, ""))),
    );
  return heading?.start ?? paper.pageStarts[pageIndex]!;
}

/** Another reference with the same first author and year: "Marsh et al. 2017" can be each of the two. */
function hasTwin(
  { text, lines }: PaperText,
  { start, authors: [author], year }: PrintedReference,
  { list, marked }: { readonly list: Range; readonly marked: string },
): boolean {
  const pattern = dynamicRegExp(
    NAME_PATTERN,
    author!.isCjk
      ? `^[^\\p{L}]{0,6}${nameSource(marked)}`
      : `^\\W{0,3}${nameSource(author!.name)}(?!\\p{L}),?\\s+(?!et\\s+al|and\\s)\\p{L}`,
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
const NAME_WORD = `\\p{Lu}(?:${LETTER}|'(?!s\\b))*`;
const NAME = `(?:${PARTICLE}[\\s-]+){0,3}${NAME_WORD}(?:(?:[\\s-]+${PARTICLE}){0,2}[\\s-]${NAME_WORD})?`;
/** "ᆞ" is the dot of some Korean fonts. */
const CJK_LINK = "(?:[、·・‧ᆞ和与與及と와과및]|以及|および)";
const LINK = `(?:,\\s*(?:and|&)?|and|&|und|y|et(?!\\s+al)|${CJK_LINK})`;
const CJK_ET_AL = "(?:等人?|ら|ほか|他|등|외(?:\\s*\\d+\\s*[인명])?)";
const ET_AL = `(?<etAl>\\s*,?\\s*(?:et\\s+al\\b\\.?|(?:and|&)\\s+(?:colleagues|others|co-?workers)|${CJK_ET_AL}))?`;
const YEAR_IN_TEXT = "(?:1[89]|20)\\d\\d\\s?[a-z]?";
/** The other years of "Marsh (2017, 2019)" before this one. */
const YEARS_BEFORE = `(?:${YEAR_IN_TEXT}(?:\\s*[,;&/–、-]\\s*|\\s+and\\s+)(?:[a-z]\\s*,\\s*)*)*`;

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

/** The name before "和" or "," or the letter that touches the marker. */
const LETTER_BEFORE = dynamicRegExp<
  string,
  { names: { linked: string | undefined; touching: string | undefined } }
>(
  "a letter of the script of a name",
  `(?:(?<linked>\\p{L})\\s*${CJK_LINK}|(?<touching>${CJK.source})\\s*,?)\\s*$`,
  "u",
);

/** "张三和李四 (2020)" and "王李四 (2020)" cite another reference than that of 李四 when the list prints these names so. */
function isPartOfNames(
  lead: string,
  forms: string,
  listText: () => string,
): boolean {
  const { linked, touching } = LETTER_BEFORE.exec(lead)?.groups ?? {};
  const letter = linked ?? touching;
  return (
    letter !== undefined &&
    dynamicRegExp(
      NAME_PATTERN,
      `${letter}(?:[^,;、]{0,12}${LINK})?\\s*(?:${forms})`,
      "u",
    ).test(listText())
  );
}

/** Chinese, Japanese and Korean lists print "김철수 (2021)" as the text does. */
const startsLine = (paper: PaperText, at: number): boolean =>
  !/\p{L}/u.test(
    paper.text.slice(paper.lines[lineIndexAt(paper, at)]!.start, at),
  );

/** "Marsh and Holt (2014)", "Marsh et al., 2014", "张三等 (2020)": where the text cites this reference by its authors and its year. */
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
  const [author, ...others] = printed.authors as [Author, ...Author[]];
  const first = author.forms.join("|");
  const isCapital = /^\p{Lu}/u.test(author.name);
  const name = [
    ...others.flatMap(({ isCjk, forms }) => (isCjk ? forms : [])),
    `(?:\\p{Lu}\\.\\s*){0,3}${NAME}`,
  ].join("|");
  const names = dynamicRegExp(NAME_PATTERN, name, "gu");
  const pattern = dynamicRegExp<
    string,
    { names: { first: string; others: string; etAl: string | undefined } }
  >(
    NAME_PATTERN,
    `(?<!${LETTER}-)(?<first>${first})(?:'s?)?(?<others>(?:\\s*${LINK}\\s*(?:${name})){0,12}?)${ET_AL}(?:\\s*'s?)?\\s*[,;:]?\\s*[([]?\\s*${YEARS_BEFORE}$`,
    "u",
  );
  let listText: string | undefined;
  const textOfList = () =>
    (listText ??= unaccented(text.slice(list.start)).text);
  const twins = new Map<string, boolean>();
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
    const start = from + before.offsets[match.index]!;
    const { first: marked, others: printedOthers, etAl } = match.groups;
    const lead = before.text.slice(Math.max(0, match.index - 12), match.index);
    // The last author of another reference: "Holt and Marsh (2014)"
    if (
      /(?:\band|&)\s*$/u.test(lead) &&
      !/(?:\)|\d[a-z]?),?\s*(?:and|&)\s*$/u.test(lead)
    )
      continue;
    if (isPartOfNames(lead, first, textOfList)) continue;
    // "李明，2020年发表" is no citation.
    if (author.isCjk && !/[([][^)\]]*$/u.test(before.text)) continue;
    if (author.isCjk && start >= list.start && startsLine(paper, start))
      continue;
    const cited = printedOthers.match(names) ?? [];
    if (!cited.every((other, index) => isNameOf(others[index], other)))
      continue;
    if (etAl === undefined) {
      if (cited.length !== others.length) continue;
      if (isCapital && cited.length === 0 && !/^\p{Lu}/u.test(match[0]))
        continue;
    } else {
      if (!printed.hasMoreAuthors) continue;
      if (cited.length === 0) {
        const isAmbiguous =
          twins.get(marked) ?? hasTwin(paper, printed, { list, marked });
        twins.set(marked, isAmbiguous);
        if (isAmbiguous) continue;
      }
    }
    markers.push({ start, end: years.end });
  }
  return markers;
}
