import type { CitableItem } from "#queries/citable-items.ts";

import { regex } from "@zotlit/config/regex";

import type { Hit } from "./cited-work.ts";
import {
  addTo,
  CJK,
  eachMatch,
  placeInJournal,
  plain,
  yearOf,
} from "./cited-work.ts";

/** A reference that prints no title: "M. Cerezo, A. Arrasmith, et al., Nat. Rev. Phys. 3, 625 (2021)". */
interface UntitledWork {
  readonly itemID: number;
  readonly year: number;
  /** `given`: the first names, because a reference can print them between two authors. */
  readonly authors: readonly {
    readonly name: string;
    readonly given: readonly string[];
  }[];
  readonly journals: readonly (readonly string[])[];
  readonly volume: string;
  readonly page: string;
}

/** By the first word of the first author. */
export type UntitledWorks = Map<string, UntitledWork[]>;

const NOT_LETTERS = /[^\p{L}]+/u;
const SMALL_WORDS = new Set([
  "of",
  "the",
  "and",
  "in",
  "for",
  "on",
  "et",
  "de",
  "la",
]);

/** "Phys. Rev. A" keeps its last word: it is a section, not an article. */
const journalWords = (name: string): string[] =>
  plain(name.replace(/\s*[:(].*$/su, ""))
    .split(NOT_LETTERS)
    .filter((word) => word !== "" && !SMALL_WORDS.has(word))
    .filter((word, at, words) => word !== "a" || at === words.length - 1);

function untitledWorkOf(item: CitableItem): UntitledWork | null {
  const { fields, itemID, itemType, creators } = item;
  if (itemType !== "journalArticle" || CJK.test(fields.title ?? ""))
    return null;
  const authors = creators
    .map(({ lastName, firstName }) => ({
      name: plain(lastName).trim(),
      given: plain(firstName)
        .split(NOT_LETTERS)
        .filter((word) => word.length > 2),
    }))
    .filter(({ name }) => name.length > 1);
  const year = yearOf(item);
  if (authors.length === 0 || year === 0) return null;
  return {
    itemID,
    year,
    authors,
    journals: [fields.publicationTitle, fields.journalAbbreviation]
      .map((name) => journalWords(name ?? ""))
      .filter(([first]) => first !== undefined && first !== "arxiv"),
    ...placeInJournal(item),
  };
}

export function addUntitledWork(works: UntitledWorks, item: CitableItem): void {
  const work = untitledWorkOf(item);
  if (work !== null)
    addTo(works, work.authors[0]!.name.split(NOT_LETTERS)[0]!, work);
}

/** Each reference to the item without its title prints the first author and one of the others. */
export function wordsOfUntitled(
  item: CitableItem,
): { readonly author: string; readonly others: readonly string[] } | null {
  const work = untitledWorkOf(item);
  if (work === null) return null;
  const { authors, volume, page } = work;
  const [author, ...coauthors] = authors.map(({ name }) => name);
  // A long list can miss one of its names.
  const others = volume === "" ? [page, ...coauthors.slice(0, 2)] : [volume];
  return { author: author!, others };
}

const REFERENCE_CHARACTERS = 900;
const LEAD_CHARACTERS = 24;

/** "A. Smith, M. Cerezo": the name is not the first author. */
const AFTER_ANOTHER_NAME =
  /(?:\p{L}\.?,|\band|&)\s*(?:\p{L}\p{M}*\.?[\s-]*){0,3}$/iu;

const ET_AL_NEAR =
  /^[^\p{L}]*(?:[a-z]{1,2}[.\s-]*){0,4}[,.;\s]*(?:et al|and others|& al)/u;
const ET_AL =
  /^[^\p{L}]*(?:[a-z]{1,2}[.\s-]+){0,4}[,.;\s]*(?:et al\.?|and others|& al\.?)[,.;:\s]*/u;
/** The initials of the last author and the marks after them. */
const LAST_INITIALS =
  /^[^\p{L}\p{N}(]*(?:[a-z](?!\p{L})[.\s-]*){0,4}[^\p{L}\p{N}(]*/u;

const AUTHOR_GAP = 34;
/** A list of this length can print one name in another way. */
const LONG_AUTHOR_LIST = 5;
const NAME_LINKS = new Set([
  "and",
  "van",
  "von",
  "der",
  "den",
  "del",
  "della",
  "dos",
  "und",
  "jr",
]);

const isLetter = (character: string | undefined): boolean =>
  character !== undefined && /\p{L}/u.test(character);

interface AuthorList {
  readonly end: number;
  readonly named: number;
  readonly isWhole: boolean;
}

/** Null when the text there names other authors. */
function readAuthors(
  text: string,
  { authors }: UntitledWork,
): AuthorList | null {
  if (!text.startsWith(authors[0]!.name)) return null;
  let end = authors[0]!.name.length;
  let next = 1;
  let missed = 0;
  const namesOnly = (gap: string) =>
    (gap.match(/\p{L}{3,}/gu) ?? []).every(
      (word) =>
        NAME_LINKS.has(word) ||
        authors[next - 1]!.given.includes(word) ||
        authors[next]!.given.includes(word),
    );
  for (; next < authors.length; next++) {
    const { name } = authors[next]!;
    const start = text.indexOf(name, end);
    const follows =
      start >= 0 &&
      start - end <= AUTHOR_GAP &&
      (missed > 0 || namesOnly(text.slice(end, start))) &&
      !isLetter(text[start - 1]) &&
      !isLetter(text[start + name.length]);
    if (follows) {
      end = start + name.length;
      continue;
    }
    if (
      missed > 0 ||
      authors.length < LONG_AUTHOR_LIST ||
      ET_AL_NEAR.test(text.slice(end, end + 40))
    )
      break;
    missed++;
  }
  const named = next - missed;
  const etAl = ET_AL.exec(text.slice(end))?.[0];
  if (etAl !== undefined)
    return {
      end: end + etAl.length,
      named,
      isWhole: next === authors.length && missed === 0,
    };
  if (next < authors.length) return null;
  const initials = LAST_INITIALS.exec(text.slice(end))![0];
  return { end: end + initials.length, named, isWhole: missed === 0 };
}

const YEAR_BEFORE =
  "(?:\\(?(?<yearBefore>(?:1[89]|20)\\d\\d)[a-z]?\\)?[.,:;\\s]*)?";
const JOURNAL = "(?<journal>\\p{L}[\\p{L}.\\s&:-]{1,70}?)[,.\\s]*";
const VOLUME = "(?:vol\\.?\\s*)?(?<volume>\\d{1,4})\\s*";
const ISSUE_IN_BRACKETS =
  "(?:\\((?!\\s*(?:1[89]|20)\\d\\d\\s*\\))\\s*[\\w\\s–-]{1,9}\\))?\\s*[,:;(]?\\s*";
const ISSUE = "(?:(?:no|issue)\\.?\\s*\\d+\\s*,?\\s*)?";
const PAGE = "(?:(?:pp?|art)\\.?\\s*)?(?<page>[a-z]?\\d+)?";
/** The journal comes directly after the authors, or after the year. */
const JOURNAL_PLACE = regex.as<
  string,
  {
    names: {
      yearBefore: string | undefined;
      journal: string;
      volume: string;
      page: string | undefined;
      rest: string;
    };
  }
>(
  `^${YEAR_BEFORE}${JOURNAL}${VOLUME}${ISSUE_IN_BRACKETS}${ISSUE}${PAGE}(?<rest>[^\\p{L}]{0,40})`,
  "u",
);
const YEAR = /(?<!\d)(?:1[89]|20)\d\d(?!\d)/gu;
const ONLY_YEAR = /^(?:1[89]|20)\d\d$/u;

const isNameOf = (
  cited: readonly string[],
  journal: readonly string[],
): boolean =>
  cited.length === journal.length &&
  cited.every(
    (word, at) =>
      journal[at]!.startsWith(word) ||
      (word.length > 3 && word.startsWith(journal[at]!)),
  );

/** The length of the journal, volume, page and year at the start of `text`, or null when they are not those of the work. */
function endOfPlace(
  text: string,
  { authors, journals, volume, page, year }: UntitledWork,
  { named, isWhole }: AuthorList,
): number | null {
  const found = JOURNAL_PLACE.exec(text);
  if (found === null) return null;
  const { yearBefore, journal, rest, ...cited } = found.groups;
  const hasVolume = volume !== "" && volume === cited.volume;
  const hasPage = page !== "" && page === cited.page;
  const words = journalWords(journal);
  const hasJournal = journals.some((name) => isNameOf(words, name));
  if (!hasJournal && !(isWhole && hasVolume && hasPage && page.length > 2))
    return null;
  if (volume !== "" && !hasVolume) return null;
  if (
    page !== "" &&
    cited.page !== undefined &&
    !hasPage &&
    !ONLY_YEAR.test(cited.page)
  )
    return null;
  const years = [
    yearBefore ?? "",
    ...(`${cited.page ?? ""} ${rest}`.match(YEAR) ?? []),
    ONLY_YEAR.test(cited.volume) ? cited.volume : "",
  ];
  const hasYear = years.some(
    (printed) => Math.abs(Number(printed) - year) <= 1,
  );
  if (!hasYear && !(hasVolume && hasPage)) return null;
  if (!hasVolume && !hasPage && !(authors.length >= 3 && named >= 3))
    return null;
  const yearAfter = [...rest.matchAll(YEAR)][0];
  const afterPlace =
    yearAfter === undefined ? 0 : yearAfter.index + yearAfter[0].length;
  return found[0].length - rest.length + afterPlace;
}

/** The characters of the text from `start` that give the first `length` characters of `foldReference`. */
function lengthInText(text: string, start: number, length: number): number {
  let end = start;
  for (let folded = 0; folded < length && end < text.length;) {
    const spaces = /^\s+/u.exec(text.slice(end, end + 20))?.[0];
    const character = spaces ?? String.fromCodePoint(text.codePointAt(end)!);
    end += character.length;
    folded += spaces ? 1 : plain(character).length;
  }
  return end - start;
}

const foldReference = (text: string): string =>
  plain(text).replaceAll(/\s+/gu, " ");

const CAPITAL_WORD = /\p{Lu}[\p{L}\p{M}]+/gu;

export const untitledHits = (
  works: UntitledWorks,
  text: string,
  add: (hit: Hit) => void,
): Generator<void, void> =>
  eachMatch(text, CAPITAL_WORD, (start, word) => {
    const candidates = works.get(plain(word));
    if (
      candidates === undefined ||
      AFTER_ANOTHER_NAME.test(
        text.slice(Math.max(0, start - LEAD_CHARACTERS), start),
      )
    )
      return;
    const reference = foldReference(
      text.slice(start, start + REFERENCE_CHARACTERS),
    );
    for (const work of candidates) {
      const authors = readAuthors(reference, work);
      if (authors === null) continue;
      const place = endOfPlace(reference.slice(authors.end), work, authors);
      if (place === null) continue;
      const length = lengthInText(text, start, authors.end + place);
      add({ itemID: work.itemID, start, end: start + length });
    }
  });
