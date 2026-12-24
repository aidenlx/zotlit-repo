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

/** What a reference with no title prints: "M. Cerezo, A. Arrasmith, et al., Nat. Rev. Phys. 3, 625 (2021)". */
interface UntitledWork {
  readonly itemID: number;
  readonly year: number;
  readonly authors: readonly {
    readonly name: string;
    /** A reference can print them between two authors. */
    readonly firstNames: readonly string[];
  }[];
  readonly journals: readonly (readonly string[])[];
  readonly volume: string;
  readonly page: string;
}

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
      firstNames: plain(firstName)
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

/** A reference with no title prints `author` and at least one of `others`. */
export function wordsOfUntitled(
  item: CitableItem,
): { readonly author: string; readonly others: readonly string[] } | null {
  const work = untitledWorkOf(item);
  if (work === null) return null;
  const { authors, volume, page } = work;
  const [author, ...coauthors] = authors.map(({ name }) => name);
  // `readAuthors` accepts a long list that misses one name.
  const others = volume === "" ? [page, ...coauthors.slice(0, 2)] : [volume];
  return { author: author!, others };
}

const REFERENCE_CHARACTERS = 900;
const LEAD_CHARACTERS = 24;

/** "A. Smith, M. Cerezo": the name is not the first author. */
const AFTER_ANOTHER_NAME =
  /(?:\p{L}\.?,|\band|&)\s*(?:\p{L}\p{M}*\.?[\s-]*){0,3}$/iu;

const ET_AL =
  /^[^\p{L}]*(?:[a-z]{1,2}[.\s-]+){0,4}[,.;\s]*(?:et al\.?|and others|& al\.?)[,.;:\s]*/u;
/** ", A., " in "Marsh, A., Phys. Rev." */
const LAST_INITIALS =
  /^[^\p{L}\p{N}(]*(?:[a-z](?!\p{L})[.\s-]*){0,4}[^\p{L}\p{N}(]*/u;

const AUTHOR_GAP = 34;
/** From this length, a list can print one name in another way. */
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

/** The words of three letters or more that can stand between two authors. */
type AllowedWords = ReadonlySet<string> | "any";

interface AuthorList {
  readonly end: number;
  readonly named: number;
  readonly isWhole: boolean;
}

/** Null when no such name is near `from`, or when the text names another person before it. */
function endOfNextAuthor(
  text: string,
  from: number,
  { name, allowed }: { readonly name: string; readonly allowed: AllowedWords },
): number | null {
  const start = text.indexOf(name, from);
  if (start < 0 || start - from > AUTHOR_GAP) return null;
  const end = start + name.length;
  if (isLetter(text[start - 1]) || isLetter(text[end])) return null;
  const between = text.slice(from, start).match(/\p{L}{3,}/gu) ?? [];
  return allowed === "any" || between.every((word) => allowed.has(word))
    ? end
    : null;
}

function readAuthors(
  text: string,
  { authors }: UntitledWork,
): AuthorList | null {
  if (!text.startsWith(authors[0]!.name)) return null;
  let end = authors[0]!.name.length;
  let read = 1;
  let hasMissed = false;
  for (; read < authors.length; read++) {
    const { name, firstNames } = authors[read]!;
    const allowed = hasMissed
      ? "any"
      : new Set([
          ...NAME_LINKS,
          ...authors[read - 1]!.firstNames,
          ...firstNames,
        ]);
    const next = endOfNextAuthor(text, end, { name, allowed });
    if (next !== null) end = next;
    else if (
      hasMissed ||
      authors.length < LONG_AUTHOR_LIST ||
      ET_AL.test(text.slice(end, end + 40))
    )
      break;
    else hasMissed = true;
  }
  const isAtEnd = read === authors.length;
  const etAl = ET_AL.exec(text.slice(end))?.[0];
  if (etAl === undefined && !isAtEnd) return null;
  const rest = etAl ?? LAST_INITIALS.exec(text.slice(end))![0];
  return {
    end: end + rest.length,
    named: hasMissed ? read - 1 : read,
    isWhole: isAtEnd && !hasMissed,
  };
}

const YEAR_BEFORE =
  "(?:\\(?(?<yearBefore>(?:1[89]|20)\\d\\d)[a-z]?\\)?[.,:;\\s]*)?";
const JOURNAL = "(?<journal>\\p{L}[\\p{L}.\\s&:-]{1,70}?)[,.\\s]*";
const VOLUME = "(?:vol\\.?\\s*)?(?<volume>\\d{1,4})\\s*";
const ISSUE_IN_BRACKETS =
  "(?:\\((?!\\s*(?:1[89]|20)\\d\\d\\s*\\))\\s*[\\w\\s–-]{1,9}\\))?\\s*[,:;(]?\\s*";
const ISSUE = "(?:(?:no|issue)\\.?\\s*\\d+\\s*,?\\s*)?";
const PAGE = "(?:(?:pp?|art)\\.?\\s*)?(?<page>[a-z]?\\d+)?";
/** "phys. rev. lett. 77, 120501 (2019)" or "2019, physical review letters 77 (12), 120501" */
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

interface PrintedPlace {
  readonly journal: string;
  readonly volume: string;
  readonly page: string | undefined;
  readonly years: readonly string[];
}

function isPlaceOf(
  printed: PrintedPlace,
  { journals, volume, page, year }: UntitledWork,
  { named, isWhole }: AuthorList,
): boolean {
  const hasVolume = volume !== "" && volume === printed.volume;
  const hasPage = page !== "" && page === printed.page;
  const hasBoth = hasVolume && hasPage;
  const hasOtherVolume = volume !== "" && !hasVolume;
  const hasOtherPage =
    page !== "" &&
    !hasPage &&
    printed.page !== undefined &&
    !ONLY_YEAR.test(printed.page);
  if (hasOtherVolume || hasOtherPage) return false;
  const words = journalWords(printed.journal);
  const hasJournal = journals.some((name) => isNameOf(words, name));
  const hasYear = printed.years.some(
    (found) => Math.abs(Number(found) - year) <= 1,
  );
  return (
    (hasJournal || (isWhole && hasBoth && page.length > 2)) &&
    (hasYear || hasBoth) &&
    (hasVolume || hasPage || named >= 3)
  );
}

function lengthOfPlace(
  text: string,
  work: UntitledWork,
  authors: AuthorList,
): number | null {
  const found = JOURNAL_PLACE.exec(text);
  if (found === null) return null;
  const { yearBefore, journal, volume, page, rest } = found.groups;
  const years = [
    yearBefore ?? "",
    ...(`${page ?? ""} ${rest}`.match(YEAR) ?? []),
    ONLY_YEAR.test(volume) ? volume : "",
  ];
  if (!isPlaceOf({ journal, volume, page, years }, work, authors)) return null;
  const yearAfter = [...rest.matchAll(YEAR)][0];
  const afterPlace =
    yearAfter === undefined ? 0 : yearAfter.index + yearAfter[0].length;
  return found[0].length - rest.length + afterPlace;
}

function unfoldedLength(
  text: string,
  start: number,
  foldedLength: number,
): number {
  let end = start;
  for (let folded = 0; folded < foldedLength && end < text.length;) {
    const spaces = /^\s+/u.exec(text.slice(end, end + 20))?.[0];
    const character = spaces ?? String.fromCodePoint(text.codePointAt(end)!);
    end += character.length;
    folded += spaces ? 1 : plain(character).length;
  }
  return end - start;
}

const foldReference = (text: string): string =>
  plain(text).replaceAll(/\s+/gu, " ");

const CAPITAL_WORD = "\\p{Lu}[\\p{L}\\p{M}]+";
/** "van" in "van der Meer" */
const SMALL_WORD_OF_NAME =
  "(?<!\\p{L})\\p{Ll}{1,4}(?=\\s+(?:\\p{Ll}{1,4}\\s+)?\\p{Lu})";
/** "D" in "D'Ariano" */
const LETTER_OF_NAME = "(?<!\\p{L})\\p{L}(?=['‘’ʼ]\\p{Lu})";
const NAME_START = regex.as<string>(
  `${CAPITAL_WORD}|${SMALL_WORD_OF_NAME}|${LETTER_OF_NAME}`,
  "gu",
);

export const untitledHits = (
  works: UntitledWorks,
  text: string,
  add: (hit: Hit) => void,
): Generator<void, void> =>
  eachMatch(text, NAME_START, (start, word) => {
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
      const place = lengthOfPlace(reference.slice(authors.end), work, authors);
      if (place === null) continue;
      const length = unfoldedLength(text, start, authors.end + place);
      add({ itemID: work.itemID, start, end: start + length });
    }
  });
