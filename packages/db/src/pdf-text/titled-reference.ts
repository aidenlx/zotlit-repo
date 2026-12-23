import type { CitableItem } from "#queries/citable-items.ts";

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

/** `alone`: a title of this length needs only one of author and year beside it. */
const TITLE_LETTERS = {
  latin: { min: 20, alone: 35 },
  cjk: { min: 8, alone: 14 },
};

const KEY_LETTERS = 8;
const DOI_KEY_CHARACTERS = 9;
const NEAR_YEARS = 1;

/** Where the authors and the year of a reference stand, in characters from its title. */
const REACH = { before: 320, yearBefore: 170, after: 260 };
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
  const { min, alone } = isCjk ? TITLE_LETTERS.cjk : TITLE_LETTERS.latin;
  if (title.length < min) return;
  const authors = item.creators
    .map(({ lastName }) => lettersOf(lastName))
    .filter((name) => name.length > (isCjk ? 0 : 1));
  addTo(works.byTitleStart, title.slice(0, KEY_LETTERS), {
    itemID,
    title,
    isCjk,
    isLong: title.length >= alone,
    isBook: item.itemType === "book",
    year: yearOf(item),
    authors: [...new Set(authors)],
    venues: [fields.publicationTitle, fields.journalAbbreviation]
      .map((venue) => lettersOf(venue ?? ""))
      .filter((venue) => venue.length > 3),
  });
}

const LETTER = /[\p{L}\p{N}]/u;

/** `lettersOf` for one character. Most are ASCII. */
function letterOf(character: string): string {
  const code = character.codePointAt(0)!;
  if (code >= 128) return lettersOf(character);
  const isUpper = code > 64 && code < 91;
  const isLetter =
    (code > 47 && code < 58) || (code > 96 && code < 123) || code === 95;
  return isUpper ? character.toLowerCase() : isLetter ? character : "";
}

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

/** The number of a manuscript line, at `at` in the middle of a title. */
const lineNumberAt = (text: string, at: number): string | undefined =>
  /\s/u.test(text[at - 1] ?? "")
    ? LINE_NUMBER.exec(text.slice(at, at + 6))?.[0]
    : undefined;

/** The place after the title, or null when the text there is another one. */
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

const YEARS = /(?<![\d.])(?:1[5-9]|20)\d\d(?!\d)/gu;

/** What stands around a title that ends at `end`. */
function surroundings(
  text: string,
  { authors, year, venues }: TitledWork,
  { start, end }: Omit<Hit, "itemID">,
) {
  const before = lettersOf(
    text.slice(Math.max(0, start - REACH.before), start),
  );
  const after = lettersOf(text.slice(end, end + REACH.after));
  const nearAfter = after.slice(0, AUTHOR_LETTERS_AFTER);
  const years = [
    text.slice(Math.max(0, start - REACH.yearBefore), start),
    text.slice(end, end + REACH.after),
  ].flatMap((part) => part.match(YEARS) ?? []);
  return {
    hasAuthor: authors.some(
      (name) => before.includes(name) || nearAfter.includes(name),
    ),
    hasYear:
      year > 0 &&
      years.some((found) => Math.abs(Number(found) - year) <= NEAR_YEARS),
    hasVenue: venues.some((venue) => after.startsWith(venue)),
  };
}

const TITLE_ENDS = /^\s*(?:$|[.,;?!()[\]“”"'‘’«»《》〈〉。，．、；]|[-–—]\s)/u;
const SUBTITLE_FOLLOWS = /^\s*[:：]/u;
const VENUE_FOLLOWS = /^\s+(?:[\p{Lu}\d]|npj\s)/u;
const AFTER_IN = /\bIn:?\s*[“"'‘]?$/u;

function isReference(
  text: string,
  work: TitledWork,
  place: Omit<Hit, "itemID">,
): boolean {
  const { start, end } = place;
  if (!work.isCjk && LETTER.test(text[end] ?? "")) return false;
  // "In: <title>" names the book that holds the cited chapter.
  if (!work.isBook && AFTER_IN.test(text.slice(Math.max(0, start - 6), start)))
    return false;
  const { hasAuthor, hasYear, hasVenue } = surroundings(text, work, place);
  const next = text.slice(end, end + 8);
  if (TITLE_ENDS.test(next)) {
    if (!work.isLong) return hasAuthor && hasYear;
    const saysNoMore = work.authors.length === 0 && work.year === 0;
    return hasAuthor || hasYear || saysNoMore;
  }
  if (!work.isLong || !hasAuthor || !hasYear) return false;
  return SUBTITLE_FOLLOWS.test(next) || VENUE_FOLLOWS.test(next) || hasVenue;
}

/** Punctuation, a year, a dash, an article or "In" after punctuation, or the initials of an author. */
const BEFORE_TITLE =
  /[.,;:?!()[\]“”"'‘’«»„《》〈〉。，．、：；–—\n]\s*|\b(?:1[5-9]|20)\d\d[a-z]?\s+|\s-\s+|(?<=[.,;:?!()[\]“”"'‘’«»\n]\s*|\d\s+)(?:The|An?)\s+|\bIn:?\s+|(?<![\p{L}\p{N}])(?!(?:IN|OF|ON|TO|BY|AN|FOR|THE|AND|A)\s)\p{Lu}{1,3}\s+/gu;

export function* titleHits(
  { byTitleStart }: TitledWorks,
  text: string,
  add: (hit: Hit) => void,
): Generator<void, void> {
  let last = -1;
  const tryAt = (from: number) => {
    if (from === last) return;
    last = from;
    for (const work of byTitleStart.get(firstLetters(text, from)) ?? []) {
      const end = endOfTitle(text, from, work.title);
      if (end === null || !isReference(text, work, { start: from, end }))
        continue;
      const lead = text.slice(from, end).search(LETTER);
      add({ itemID: work.itemID, start: from + lead, end });
    }
  };
  tryAt(0);
  yield* eachMatch(text, BEFORE_TITLE, (start, match) =>
    tryAt(start + match.length),
  );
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
