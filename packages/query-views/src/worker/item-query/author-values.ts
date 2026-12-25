import { Effect } from "effect";

import { searchFold } from "@zotlit/shared/search-fold";

import type { AuthorCount, AuthorNote } from "./value-counts.ts";
import { authorTexts, fit, narrow } from "./value-counts.ts";

export interface CreatorName {
  readonly family: string;
  readonly literal: string | null;
  readonly fullName: string;
}

type PaperID = string | number;

interface Person extends CreatorName {
  readonly papers: PaperID[];
}

const NAME_BREAKS = /[^\p{L}\p{M}\p{N}]+/u;
const QUOTES = /["“”＂]/gu;
const JOINED =
  /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]+$/u;

const wordsOf = (folded: string): ReadonlySet<string> => {
  const words = folded.split(NAME_BREAKS).filter((word) => word !== "");
  return new Set(words.length > 0 ? words : [folded]);
};

/** A Chinese, Japanese or Korean name is written with no space, family part first. */
function writtenName({ family, literal, fullName }: CreatorName): string {
  const parts = fullName.split(" ");
  return literal === null && parts.every((part) => JOINED.test(part))
    ? [family, ...parts.filter((part) => part !== family)].join("")
    : fullName;
}

const readable = (name: string) =>
  name.replaceAll(QUOTES, " ").replaceAll(/\s+/gu, " ").trim();

/** The number of papers of the people, each paper once. */
function papersOf(people: readonly Person[]): number {
  const papers =
    people.length === 1
      ? people[0]!.papers
      : people.flatMap(({ papers }) => papers);
  return papers.length === 1 ? 1 : new Set(papers).size;
}

const sameItems = <A>(a: readonly A[], b: readonly A[]): boolean =>
  a.length === b.length && a.every((item) => b.includes(item));

function noteOf(value: string, people: readonly Person[]): AuthorNote | null {
  const [first] = people;
  if (first === undefined) return null;
  if (people.length > 1) return { _tag: "Names", count: people.length };
  const name = writtenName(first);
  return readable(name) === value ? null : { _tag: "Name", name };
}

/** The value with the papers and the names of the people that it finds. */
const countOf = (value: string, people: readonly Person[]): AuthorCount => ({
  value,
  papers: papersOf(people),
  note: noteOf(value, people),
  mostlyOthers: false,
});

const put = (index: Map<string, Person[]>, key: string, person: Person) => {
  const known = index.get(key);
  if (known) known.push(person);
  else index.set(key, [person]);
};

type Find = (value: string) => readonly Person[];

/** The family name and the full names of the people of one family, without most of the full names that do not fit the typed text. */
function entriesOf(
  people: readonly Person[],
  find: Find,
  fits: (text: string) => boolean,
): AuthorCount[] {
  const [first] = people;
  if (first === undefined) return [];
  const name = readable(first.literal ?? first.family);
  const found = find(name);
  const family = countOf(name, found);
  const fullNames = found.length > 1 ? people : [];
  return [
    { ...family, mostlyOthers: papersOf(people) * 2 < family.papers },
    ...fullNames.flatMap((person) => {
      const value = readable(writtenName(person));
      // A joined name can find another person, whose name can fit.
      if (!fits(value) && !JOINED.test(value)) return [];
      const named = find(value);
      return sameItems(named, found) ? [] : [countOf(value, named)];
    }),
  ];
}

/** A search that runs beside this work gets the worker after each step, so a step takes about 1 ms. */
const inSteps = Effect.fnUntraced(function* <A>(
  items: Iterable<A>,
  size: number,
  take: (item: A) => void,
) {
  const left = Iterator.from(items);
  // `Array.chunksOf` copies the rest of the list for each chunk.
  const step = () => {
    for (let taken = 0; taken < size; taken++) {
      const next = left.next();
      if (next.done) return false;
      take(next.value);
    }
    return true;
  };
  while (yield* Effect.sync(step)) yield* Effect.yieldNow;
});

const PEOPLE_IN_STEP = 1_000;
const FAMILIES_IN_STEP = 250;

/** The creators of the papers. */
export class AuthorIndex {
  readonly #people = new Map<string, Person>();

  add(paper: PaperID, names: readonly CreatorName[]): void {
    for (const name of names) {
      const key = searchFold(name.fullName);
      if (key === "") continue;
      const known = this.#people.get(key);
      if (known === undefined)
        this.#people.set(key, { ...name, papers: [paper] });
      else known.papers.push(paper);
    }
  }

  /** At most `limit` values: each family name, and also the full names of a family whose name finds more than one person. */
  readonly values = Effect.fnUntraced(function* (
    this: AuthorIndex,
    typed: string,
    limit: number,
  ) {
    const find = yield* this.#finder();
    const families = new Map<string, Person[]>();
    yield* inSteps(this.#people.values(), PEOPLE_IN_STEP, (person) =>
      put(families, searchFold(person.literal ?? person.family), person),
    );
    const folded = searchFold(typed.trim());
    const fits = (text: string) => fit(searchFold(text), folded) > 0;
    const offered = new Map<string, AuthorCount>();
    yield* inSteps(families.values(), FAMILIES_IN_STEP, (people) => {
      for (const entry of entriesOf(people, find, fits))
        if (
          entry.value !== "" &&
          entry.papers > 0 &&
          authorTexts(entry).some((text) => fits(text))
        )
          offered.set(entry.value, entry);
    });
    const fitting = yield* Effect.sync(() =>
      narrow([...offered.values()], typed, authorTexts),
    );
    return { values: fitting.slice(0, limit), cut: fitting.length > limit };
  });

  /** The people that a value finds, as `creators.named` does: a name holds each word of the value, given names too, or is the value with no space. */
  readonly #finder = Effect.fnUntraced(function* (this: AuthorIndex) {
    const byWord = new Map<string, Person[]>();
    const byForm = new Map<string, Person[]>();
    const wordsByPerson = new Map<Person, ReadonlySet<string>>();
    yield* inSteps(this.#people, PEOPLE_IN_STEP, ([folded, person]) => {
      const held = wordsOf(folded);
      wordsByPerson.set(person, held);
      for (const word of held) put(byWord, word, person);
      const parts = folded.split(" ");
      if (!parts.some((part) => JOINED.test(part))) return;
      put(byForm, parts.join(""), person);
      put(byForm, parts.toReversed().join(""), person);
    });
    const find: Find = (value) => {
      const folded = searchFold(value);
      const words = [...wordsOf(folded)];
      const [rarest = []] = words
        .map((word) => byWord.get(word) ?? [])
        .toSorted((a, b) => a.length - b.length);
      const named =
        words.length === 1
          ? rarest
          : rarest.filter((person) => {
              const held = wordsByPerson.get(person)!;
              return words.every((word) => held.has(word));
            });
      const joined = JOINED.test(folded) ? byForm.get(folded) : undefined;
      return joined ? [...new Set([...named, ...joined])] : named;
    };
    return find;
  });
}
