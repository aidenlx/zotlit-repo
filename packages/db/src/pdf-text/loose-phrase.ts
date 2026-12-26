import type { UnitPhrase, UnitQuery, UnitRange } from "#search/unit-search.ts";

import { foldVariants, isUnspaced, matchKey } from "@zotlit/shared/text-norm";

import { allGroups, excludedForms, quoted } from "#search/unit-search.ts";

/** A page can hold the phrase when it has at least `least` of the parts. */
export interface PhraseParts {
  /** Each is an expression for the page index. */
  readonly parts: readonly string[];
  readonly least: number;
}

/** What finds the pages that can hold a quoted phrase with other spaces or hyphens. */
export interface LoosePhrase {
  /** Between the first and the last word of the phrase. */
  readonly text: string;
  readonly phrase: UnitPhrase;
  /** The search with this phrase alone in its OR group. Null when the group has no other term. */
  readonly alone: UnitQuery | null;
  /** Read each only when the one before finds no page with the phrase. The first is one short read for a phrase whose last word is still typed. */
  readonly steps: readonly PhraseParts[];
  /** The other groups of the search, for the page index. */
  readonly otherGroups: string | null;
  readonly excluded: string | null;
}

const PART_WORDS = 3;
/** From this many words on, the parts stand side by side: fewer reads of the index, and a page still has enough of them. */
const LONG_PHRASE_WORDS = 9;

function partsOf(words: readonly string[]): string[] {
  const last = words.length - PART_WORDS;
  if (last <= 0) return [words.join(" ")];
  const step = words.length >= LONG_PHRASE_WORDS ? PART_WORDS : 1;
  return Array.from({ length: Math.ceil(last / step) + 1 }, (_, at) => {
    const start = Math.min(at * step, last);
    return words.slice(start, start + PART_WORDS).join(" ");
  });
}

const UTF8 = new TextEncoder();
const FROM_UTF8 = new TextDecoder();
const HYPHEN = /^[-\u{ad}\u{2010}\u{2011}]$/u;
const LETTERS = /^\p{L}+$/u;

function loosePhrase({
  text,
  tokens,
}: UnitPhrase): Pick<LoosePhrase, "text" | "steps"> | null {
  // The index has each character of a script with no spaces as a word, so the phrase as typed already finds it with other spaces.
  if (tokens.every(([word]) => isUnspaced(word.codePointAt(0)!))) return null;
  const bytes = UTF8.encode(text);
  const between = (start: number, end: number) =>
    FROM_UTF8.decode(bytes.subarray(start, end));
  const words = tokens.map(([word]) => word);
  const joined: string[] = [];
  for (const [at, [word, start]] of tokens.entries()) {
    const before = tokens[at - 1];
    if (
      before !== undefined &&
      HYPHEN.test(between(before[2], start)) &&
      LETTERS.test(before[0]) &&
      LETTERS.test(word)
    )
      joined.push(joined.pop()! + word);
    else joined.push(word);
  }
  const lists = [words, joined].map(partsOf);
  const whole = words.join(" ");
  const parts = [...new Set(lists.flat())].filter((part) => part !== whole);
  return parts.length === 0
    ? null
    : {
        text: between(tokens[0]![1], tokens.at(-1)![2]),
        steps: [
          ...(words.length > PART_WORDS
            ? [{ parts: [quoted(words.slice(0, -1).join(" "))], least: 1 }]
            : []),
          {
            parts: parts.map(quoted),
            least: Math.ceil(
              Math.min(...lists.map((list) => list.length)) /
                (words.length >= LONG_PHRASE_WORDS ? 2 : 3),
            ),
          },
        ],
      };
}

export const loosePhrases = (query: UnitQuery): LoosePhrase[] =>
  query.positive.flatMap((group, at) =>
    group.flatMap((phrase): LoosePhrase[] => {
      const loose = phrase.quoted ? loosePhrase(phrase) : null;
      if (loose === null) return [];
      const others = query.positive.toSpliced(at, 1);
      return [
        {
          ...loose,
          phrase,
          alone:
            group.length === 1
              ? null
              : { ...query, positive: query.positive.with(at, [phrase]) },
          otherGroups: others.length === 0 ? null : allGroups(others),
          excluded: excludedForms(query),
        },
      ];
    }),
  );

const DIGITS = /^\p{Nd}{2}$/u;

/** The places of a phrase in a text that can have other spaces and hyphens, but not between two digits: "3 5" is not "35". */
export function placesOfPhrase(text: string, phrase: string): UnitRange[] {
  const want = matchKey(phrase);
  const have = matchKey(text);
  const wanted = foldVariants(want.text);
  const held = foldVariants(have.text);
  const betweenDigits = (key: string, unit: number) =>
    DIGITS.test(key.slice(unit - 1, unit + 1));
  const isInNumber = (unit: number) =>
    betweenDigits(held, unit) && have.gaps[unit] === 0;
  const digitPairs = Array.from(want.gaps.keys()).filter((unit) =>
    betweenDigits(wanted, unit),
  );
  const places: UnitRange[] = [];
  let at = held.indexOf(wanted);
  while (at !== -1) {
    const end = at + wanted.length;
    const isPlace =
      !isInNumber(at) &&
      !isInNumber(end) &&
      digitPairs.every(
        (unit) => (want.gaps[unit] === 0) === (have.gaps[at + unit] === 0),
      );
    if (isPlace) places.push([have.sourceStart[at]!, have.sourceEnd[end - 1]!]);
    at = held.indexOf(wanted, isPlace ? end : at + 1);
  }
  return places;
}
