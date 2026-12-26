import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import type { CreatorName } from "./author-values.ts";
import { AuthorIndex } from "./author-values.ts";

const person = (given: string, family: string): CreatorName => ({
  family,
  literal: null,
  fullName: `${given} ${family}`,
});

const PAPERS: readonly (readonly CreatorName[])[] = [
  [person("Pravin", "P"), person("Kim", "Lee")],
  [person("Anna P.", "Smith")],
  [person("Jan P.", "Smith"), person("Jan P.", "Smith")],
  [person("Mei", "Chen")],
  [person("伟", "张")],
  [person("Liu", "Liu"), person("Hao", "Liu")],
  [{ family: "", literal: "World Bank", fullName: "World Bank" }],
];

it.effect(
  "gives each value with the papers and the names that a search for it finds",
  () =>
    Effect.gen(function* () {
      const index = new AuthorIndex();
      for (const [at, names] of PAPERS.entries()) index.add(String(at), names);
      const { values } = yield* index.values("", 100);
      expect(
        values.map(({ value, papers, note, mostlyOthers }) => [
          value,
          papers,
          note?._tag === "Name" ? note.name : (note?.count ?? null),
          mostlyOthers,
        ]),
      ).toEqual([
        ["P", 3, 3, true],
        ["Smith", 2, 2, false],
        ["Anna P. Smith", 1, null, false],
        ["Chen", 1, "Mei Chen", false],
        ["Hao Liu", 1, null, false],
        ["Jan P. Smith", 1, null, false],
        ["Lee", 1, "Kim Lee", false],
        ["Liu", 1, 2, false],
        ["Pravin P", 1, null, false],
        ["World Bank", 1, null, false],
        ["张", 1, "张伟", false],
      ]);
    }),
);
