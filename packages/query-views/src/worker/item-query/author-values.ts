import { searchFold } from "@zotlit/shared/search-fold";

import type { AuthorCount, AuthorNote } from "./value-counts.ts";
import { authorTexts, narrow } from "./value-counts.ts";

export interface CreatorName {
  readonly family: string;
  readonly literal: string | null;
  readonly fullName: string;
}

interface Person extends CreatorName {
  readonly words: ReadonlySet<string>;
  readonly papers: number[];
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

/** The papers of the people, each once. A large library has 100,000 people, most of them alone in what a value finds. */
function papersOf(people: readonly Person[]): number {
  const [only, ...more] = people;
  return more.length === 0
    ? (only?.papers.length ?? 0)
    : new Set(people.flatMap(({ papers }) => papers)).size;
}

/** What a value finds: the one full name, or the count of names. */
function noteOf(value: string, people: readonly Person[]): AuthorNote | null {
  const [first] = people;
  if (first === undefined) return null;
  if (people.length > 1) return { _tag: "Names", count: people.length };
  const name = writtenName(first);
  return readable(name) === value ? null : { _tag: "Name", name };
}

/** The creators of the papers. */
export class AuthorIndex {
  readonly #people = new Map<string, Person>();

  add(paper: number, names: readonly CreatorName[]): void {
    for (const name of names) {
      const key = searchFold(name.fullName);
      if (key === "") continue;
      const known = this.#people.get(key);
      if (known === undefined)
        this.#people.set(key, {
          ...name,
          words: wordsOf(key),
          papers: [paper],
        });
      else if (known.papers.at(-1) !== paper) known.papers.push(paper);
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
    const values = [...families.values()].flatMap((people) => {
      const [first] = people;
      if (first === undefined) return [];
      const value = readable(first.literal ?? first.family);
      const own = papersOf(people);
      return find(value).length > 1
        ? [
            { value, own },
            ...people.map((person) => ({
              value: readable(writtenName(person)),
              own: person.papers.length,
            })),
          ]
        : [{ value, own }];
    });
    const offered = Map.groupBy(values, ({ value }) =>
      [...wordsOf(searchFold(value))].toSorted().join(" "),
    );
    const entries = [...offered.values()].flatMap(([entry]): AuthorCount[] => {
      if (entry === undefined || entry.value === "") return [];
      const { value, own } = entry;
      const people = find(value);
      const papers = papersOf(people);
      return papers === 0
        ? []
        : [
            {
              value,
              papers,
              note: noteOf(value, people),
              mostlyOthers: own * 2 < papers,
            },
          ];
    });
    const fitting = narrow(entries, typed, authorTexts);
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
      for (const word of person.words) put(byWord, word, person);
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
      const named = rarest.filter((person) =>
        words.every((word) => person.words.has(word)),
      );
      const joined = JOINED.test(folded) ? byForm.get(folded) : undefined;
      return joined ? [...new Set([...named, ...joined])] : named;
    };
  }
}
