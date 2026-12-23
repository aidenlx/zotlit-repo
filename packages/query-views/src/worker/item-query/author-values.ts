import type { AuthorCount } from "#core/search-input/values.ts";

import { searchFold } from "@zotlit/shared/search-fold";

import { authorTexts, narrow } from "#core/search-input/values.ts";

export interface CreatorName {
  readonly family: string;
  readonly literal: string | null;
  readonly fullName: string;
}

interface Person extends CreatorName {
  readonly papers: number[];
}

const NAME_BREAKS = /[^\p{L}\p{M}\p{N}]+/u;
const QUOTES = /["“”＂]/gu;
const JOINED =
  /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]+$/u;

const wordsOf = (folded: string) => {
  const words = folded.split(NAME_BREAKS).filter((word) => word !== "");
  return words.length > 0 ? [...new Set(words)] : [folded];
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

/** The creators of the papers, kept so that a count follows `creators.named`: a name holds each word of the value, or is the value with no space. */
export class AuthorIndex {
  readonly #people = new Map<string, Person>();

  add(paper: number, names: readonly CreatorName[]): void {
    for (const name of names) {
      const key = searchFold(name.fullName);
      if (key === "") continue;
      const known = this.#people.get(key);
      if (known === undefined)
        this.#people.set(key, { ...name, papers: [paper] });
      else if (known.papers.at(-1) !== paper) known.papers.push(paper);
    }
  }

  /** At most `limit` family names, and the full names of a family name that several people share. */
  values(
    typed: string,
    limit: number,
  ): { readonly values: readonly AuthorCount[]; readonly cut: boolean } {
    const families = Map.groupBy(this.#people.values(), (person) =>
      searchFold(person.literal ?? person.family),
    );
    const entries = [...families.values()].flatMap((people) => {
      const [first] = people;
      if (first === undefined) return [];
      const papers = people.reduce(
        (sum, person) => sum + person.papers.length,
        0,
      );
      const full = writtenName(first);
      const value = readable(first.literal ?? first.family);
      const family: AuthorCount = {
        value,
        papers,
        note:
          people.length > 1
            ? { _tag: "Names", count: people.length }
            : readable(full) === value
              ? null
              : { _tag: "Name", name: full },
      };
      return people.length === 1
        ? [family]
        : [
            family,
            ...people.map((person): AuthorCount => ({
              value: readable(writtenName(person)),
              papers: person.papers.length,
              note: null,
            })),
          ];
    });
    const fitting = narrow(
      entries.filter(({ value }) => value !== ""),
      typed,
      authorTexts,
    );
    const shown = fitting.slice(0, limit);
    const count = this.#counter(shown.map(({ value }) => value));
    return {
      values: shown.map((entry) => ({ ...entry, papers: count(entry.value) })),
      cut: fitting.length > limit,
    };
  }

  #counter(values: readonly string[]) {
    const needed = new Set(
      values.flatMap((value) => wordsOf(searchFold(value))),
    );
    const byWord = new Map<string, Set<Person>>();
    const byForm = new Map<string, Set<Person>>();
    const put = (
      index: Map<string, Set<Person>>,
      key: string,
      person: Person,
    ) => {
      const known = index.get(key);
      if (known) known.add(person);
      else index.set(key, new Set([person]));
    };
    for (const [folded, person] of this.#people) {
      for (const word of wordsOf(folded))
        if (needed.has(word)) put(byWord, word, person);
      const parts = folded.split(" ");
      if (!parts.some((part) => JOINED.test(part))) continue;
      put(byForm, parts.join(""), person);
      put(byForm, parts.toReversed().join(""), person);
    }
    return (value: string): number => {
      const folded = searchFold(value);
      const sets = wordsOf(folded).map(
        (word) => byWord.get(word) ?? new Set<Person>(),
      );
      const [rarest, ...others] = sets.toSorted((a, b) => a.size - b.size);
      const named = [...(rarest ?? [])].filter((person) =>
        others.every((people) => people.has(person)),
      );
      const joined = JOINED.test(folded) ? (byForm.get(folded) ?? []) : [];
      return new Set([...named, ...joined].flatMap(({ papers }) => papers))
        .size;
    };
  }
}
