import { searchFold } from "@zotlit/shared/search-fold";

import type { AuthorCount, AuthorNote } from "./value-counts.ts";
import { authorTexts, narrow } from "./value-counts.ts";

export interface CreatorName {
  readonly family: string;
  readonly literal: string | null;
  readonly fullName: string;
}

interface Person extends CreatorName {
  /** A paper can be here more than once. */
  readonly papers: string[];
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

/** The papers of the people, each once. A large library has 100,000 people, most of them with one paper and alone in what a value finds. */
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

/** The creators of the papers. */
export class AuthorIndex {
  readonly #people = new Map<string, Person>();

  add(paper: string, names: readonly CreatorName[]): void {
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
  values(
    typed: string,
    limit: number,
  ): { readonly values: readonly AuthorCount[]; readonly cut: boolean } {
    const find = this.#finder();
    const families = Map.groupBy(this.#people.values(), (person) =>
      searchFold(person.literal ?? person.family),
    );
    const entries = [...families.values()].flatMap((people): AuthorCount[] => {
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
          const named = find(value);
          return sameItems(named, found) ? [] : [countOf(value, named)];
        }),
      ];
    });
    const offered = new Map(
      entries
        .filter(({ value, papers }) => value !== "" && papers > 0)
        .map((entry) => [entry.value, entry]),
    );
    const fitting = narrow([...offered.values()], typed, authorTexts);
    return { values: fitting.slice(0, limit), cut: fitting.length > limit };
  }

  /** The people that a value finds, as `creators.named` does: a name holds each word of the value, given names too, or is the value with no space. */
  #finder(): (value: string) => readonly Person[] {
    const byWord = new Map<string, Person[]>();
    const byForm = new Map<string, Person[]>();
    const put = (index: Map<string, Person[]>, key: string, person: Person) => {
      const known = index.get(key);
      if (known) known.push(person);
      else index.set(key, [person]);
    };
    for (const [folded, person] of this.#people) {
      for (const word of wordsOf(folded)) put(byWord, word, person);
      const parts = folded.split(" ");
      if (!parts.some((part) => JOINED.test(part))) continue;
      put(byForm, parts.join(""), person);
      put(byForm, parts.toReversed().join(""), person);
    }
    return (value) => {
      const folded = searchFold(value);
      const words = [...wordsOf(folded)];
      const [rarest = []] = words
        .map((word) => byWord.get(word) ?? [])
        .toSorted((a, b) => a.length - b.length);
      const named =
        words.length === 1
          ? rarest
          : rarest.filter(({ fullName }) => {
              const held = wordsOf(searchFold(fullName));
              return words.every((word) => held.has(word));
            });
      const joined = JOINED.test(folded) ? byForm.get(folded) : undefined;
      return joined ? [...new Set([...named, ...joined])] : named;
    };
  }
}
