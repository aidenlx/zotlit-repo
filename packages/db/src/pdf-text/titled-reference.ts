import type { CitableItem } from "#queries/citable-items.ts";

import { regex } from "@zotlit/config/regex";

import type { Hit } from "./cited-work.ts";
import {
  addTo,
  arxivOf,
  CJK,
  doiOf,
  eachMatch,
  lettersOf,
  yearOf,
} from "./cited-work.ts";

const TITLE_LETTERS = {
  latin: { min: 20, long: 35 },
  cjk: { min: 8, long: 14 },
};

const KEY_LETTERS = 8;
const DOI_KEY_CHARACTERS = 9;
const NEAR_YEARS = 1;

const REACH = { authorBefore: 320, yearBefore: 170, after: 260 };
const AUTHOR_LETTERS_AFTER = 80;

interface TitledWork {
  readonly itemID: number;
  readonly title: string;
  readonly isCjk: boolean;
  readonly isLong: boolean;
  readonly isBook: boolean;
  readonly year: number;
  readonly authors: readonly string[];
  readonly venues: readonly string[];
}

export interface TitledWorks {
  readonly byTitleStart: Map<string, TitledWork[]>;
  readonly byArxiv: Map<string, number[]>;
  readonly byDoiStart: Map<
    string,
    { readonly doi: string; readonly itemID: number }[]
  >;
}

export function addTitledWork(works: TitledWorks, item: CitableItem): void {
  const { itemID, fields } = item;
  const doi = doiOf(item);
  if (doi !== "")
    addTo(works.byDoiStart, doi.slice(0, DOI_KEY_CHARACTERS), { doi, itemID });
  const arxiv = arxivOf(item);
  if (arxiv !== "") addTo(works.byArxiv, arxiv, itemID);
  const title = lettersOf(fields.title ?? "");
  const isCjk = CJK.test(fields.title ?? "");
  const { min, long } = isCjk ? TITLE_LETTERS.cjk : TITLE_LETTERS.latin;
  if (title.length < min) return;
  const authors = item.creators
    .map(({ lastName }) => lettersOf(lastName))
    .filter((name) => name.length > (isCjk ? 0 : 1));
  addTo(works.byTitleStart, title.slice(0, KEY_LETTERS), {
    itemID,
    title,
    isCjk,
    isLong: title.length >= long,
    isBook: item.itemType === "book",
    year: yearOf(item),
    authors: [...new Set(authors)],
    venues: [fields.publicationTitle, fields.journalAbbreviation]
      .map((venue) => lettersOf(venue ?? ""))
      .filter((venue) => venue.length > 3),
  });
}

const LETTER = /[\p{L}\p{N}]/u;

const LETTERS_OF_ASCII = Array.from({ length: 128 }, (_, code) =>
  lettersOf(String.fromCharCode(code)),
);

/** A fast `lettersOf` for one character: most are ASCII. */
const letterOf = (character: string): string =>
  LETTERS_OF_ASCII[character.codePointAt(0)!] ?? lettersOf(character);

function firstLetters(text: string, from: number): string {
  let letters = "";
  for (let at = from; at < text.length && letters.length < KEY_LETTERS;) {
    const character = String.fromCodePoint(text.codePointAt(at)!);
    at += character.length;
    letters += letterOf(character);
  }
  return letters.slice(0, KEY_LETTERS);
}

const LINE_NUMBER = /^\d{1,4}\s/u;

/** "slow archives 214 of a changing climate": a manuscript can print the numbers of its lines. */
const lineNumberAt = (text: string, at: number): string | undefined =>
  /\s/u.test(text[at - 1] ?? "")
    ? LINE_NUMBER.exec(text.slice(at, at + 6))?.[0]
    : undefined;

function endOfTitle(text: string, from: number, title: string): number | null {
  let read = 0;
  for (let at = from; at < text.length;) {
    const character = String.fromCodePoint(text.codePointAt(at)!);
    const letters = letterOf(character);
    if (letters !== "" && !title.startsWith(letters, read)) {
      const lineNumber = read > 0 ? lineNumberAt(text, at) : undefined;
      if (lineNumber === undefined) return null;
      at += lineNumber.length;
      continue;
    }
    at += character.length;
    read += letters.length;
    if (read >= title.length) return at;
  }
  return null;
}

const TITLE_ENDS =
  /^\s*(?:$|[.,;?!()[\]“”"'‘’«»《》〈〉「」『』。，．、；]|[-–—]\s)/u;
const YEARS = /(?<![\d.])(?:1[5-9]|20)\d\d(?!\d)/gu;

function surroundings(
  text: string,
  { authors, year, venues }: TitledWork,
  { start, end }: Omit<Hit, "itemID">,
) {
  const before = lettersOf(
    text.slice(Math.max(0, start - REACH.authorBefore), start),
  );
  const after = lettersOf(text.slice(end, end + REACH.after));
  const nearAfter = after.slice(0, AUTHOR_LETTERS_AFTER);
  const years = [
    text.slice(Math.max(0, start - REACH.yearBefore), start),
    text.slice(end, end + REACH.after),
  ]
    .flatMap((part) => part.match(YEARS) ?? [])
    .map(Number);
  return {
    start,
    end,
    hasAuthor: authors.some(
      (name) => before.includes(name) || nearAfter.includes(name),
    ),
    hasYear:
      year > 0 && years.some((found) => Math.abs(found - year) <= NEAR_YEARS),
    hasExactYear: years.includes(year),
    hasFirstAuthorBefore: authors.length > 0 && before.includes(authors[0]!),
    isWholeTitle: TITLE_ENDS.test(text.slice(end, end + 8)),
    hasVenue: venues.some((venue) => after.startsWith(venue)),
  };
}

const SUBTITLE_FOLLOWS = /^\s*[:：]/u;
const VENUE_FOLLOWS = /^\s+(?:[\p{Lu}\d]|npj\s)/u;
const AFTER_IN = /\bIn:?\s*[“"'‘]?$/u;

type Surroundings = ReturnType<typeof surroundings>;

function isReference(
  text: string,
  work: TitledWork,
  { start, end, hasAuthor, hasYear, isWholeTitle, hasVenue }: Surroundings,
): boolean {
  if (!work.isCjk && LETTER.test(text[end] ?? "")) return false;
  // "In: <title>" names the book that holds the cited chapter.
  if (!work.isBook && AFTER_IN.test(text.slice(Math.max(0, start - 6), start)))
    return false;
  if (isWholeTitle) {
    if (!work.isLong) return hasAuthor && hasYear;
    const saysNoMore = work.authors.length === 0 && work.year === 0;
    return hasAuthor || hasYear || saysNoMore;
  }
  if (!work.isLong || !hasAuthor || !hasYear) return false;
  const next = text.slice(end, end + 8);
  return SUBTITLE_FOLLOWS.test(next) || VENUE_FOLLOWS.test(next) || hasVenue;
}

const evidenceIn = (near: Surroundings): number =>
  (near.hasAuthor ? 8 : 0) +
  (near.isWholeTitle ? 4 : 0) +
  (near.hasExactYear ? 2 : 0) +
  (near.hasFirstAuthorBefore ? 1 : 0);

const AFTER_MARK =
  "[.,;:?!()[\\]“”\"'‘’«»„《》〈〉「」『』。，．、：；–—\\n]\\s*";
const AFTER_YEAR = "\\b(?:1[5-9]|20)\\d\\d[a-z]?\\s+";
const AFTER_HYPHEN = "\\s-\\s+";
/** The item can lack the article that the reference prints. */
const AFTER_ARTICLE =
  "(?<=[.,;:?!()[\\]“”\"'‘’«»\\n]\\s*|\\d\\s+)(?:The|An?)\\s+";
const AFTER_IN_WORD = "\\bIn:?\\s+";
/** "Marsh AB ", and not a word of a title in capitals. */
const AFTER_INITIALS =
  "(?<![\\p{L}\\p{N}])(?!(?:IN|OF|ON|TO|BY|AN|FOR|THE|AND|A)\\s)\\p{Lu}{1,3}\\s+";
const BEFORE_TITLE = regex.as<string>(
  `${AFTER_MARK}|${AFTER_YEAR}|${AFTER_HYPHEN}|${AFTER_ARTICLE}|${AFTER_IN_WORD}|${AFTER_INITIALS}`,
  "gu",
);

/**
 * One hit for each item, at the place with the most evidence: the first place
 * can be a sentence, or the reference of another paper with the same title.
 */
export function* titleHits(
  { byTitleStart }: TitledWorks,
  text: string,
  add: (hit: Hit) => void,
): Generator<void, void> {
  const best = new Map<number, { hit: Hit; evidence: number }>();
  let last = -1;
  const tryAt = (from: number) => {
    if (from === last) return;
    last = from;
    for (const work of byTitleStart.get(firstLetters(text, from)) ?? []) {
      const end = endOfTitle(text, from, work.title);
      if (end === null) continue;
      const near = surroundings(text, work, { start: from, end });
      if (!isReference(text, work, near)) continue;
      const { itemID } = work;
      const evidence = evidenceIn(near);
      if (evidence <= (best.get(itemID)?.evidence ?? -1)) continue;
      const lead = text.slice(from, end).search(LETTER);
      best.set(itemID, { hit: { itemID, start: from + lead, end }, evidence });
    }
  };
  tryAt(0);
  yield* eachMatch(text, BEFORE_TITLE, (start, match) =>
    tryAt(start + match.length),
  );
  for (const { hit } of best.values()) add(hit);
}

const DOI_REACH = 160;
const DOI_GOES_ON = /^(?:[a-z0-9]|[.\-_/(:;][a-z0-9])/u;
const NEXT_FIELD = /^\.?(?:pmid|pmc|epub|http|www)/u;

/** A line end can put a space in a DOI. */
function endOfDoi(printed: string, doi: string): number {
  let end = 0;
  for (let read = 0; read < doi.length; end++)
    if (!/\s/u.test(printed[end]!)) read++;
  return end;
}

export const doiHits = (
  { byDoiStart }: TitledWorks,
  text: string,
  add: (hit: Hit) => void,
): Generator<void, void> =>
  eachMatch(text, /(?<!\d)10\./gu, (start) => {
    const printed = text.slice(start, start + DOI_REACH).toLowerCase();
    const joined = printed.replaceAll(/\s+/gu, "");
    const key = joined.slice(0, DOI_KEY_CHARACTERS);
    for (const { doi, itemID } of byDoiStart.get(key) ?? []) {
      if (!joined.startsWith(doi)) continue;
      const length = endOfDoi(printed, doi);
      const next = printed.slice(length);
      if (DOI_GOES_ON.test(next) && !NEXT_FIELD.test(next)) continue;
      add({ itemID, start, end: start + length });
    }
  });

const NAMES_ARXIV = /arxiv|abs\/|quant-ph/iu;

export const arxivHits = (
  { byArxiv }: TitledWorks,
  text: string,
  add: (hit: Hit) => void,
): Generator<void, void> =>
  eachMatch(text, /(?<!\d)\d{4}\.\s?\d{4,5}(?!\d)/gu, (start, match) => {
    const itemIDs = byArxiv.get(match.replace(/\s/u, ""));
    if (itemIDs === undefined) return;
    const end = start + match.length;
    if (NAMES_ARXIV.test(text.slice(Math.max(0, start - 30), end + 14)))
      for (const itemID of itemIDs) add({ itemID, start, end });
  });
