#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { dictionary } from "./opencc.ts";

const keepsTextLength = (character: string) => character.length === 1;

const groupOf = new Map<string, Set<string>>();
const join = (one: string, other: string) => {
  const group = groupOf.get(one) ?? new Set([one]);
  for (const member of groupOf.get(other) ?? [other]) group.add(member);
  for (const member of group) groupOf.set(member, group);
};

const simplified = dictionary("TSCharacters");
for (const entries of [
  simplified,
  dictionary("STCharacters"),
  dictionary("TWVariants"),
  dictionary("HKVariants"),
])
  for (const [character, forms] of entries)
    for (const form of forms) join(character, form);

const simplifiedForms = new Set(simplified.values().map(([first]) => first));
const groups = [...new Set(groupOf.values())]
  .map((group) =>
    [...group]
      .filter(keepsTextLength)
      .toSorted()
      .toSorted(
        (a, b) =>
          Number(simplifiedForms.has(b)) - Number(simplifiedForms.has(a)),
      ),
  )
  .filter(({ length }) => length > 1)
  .map((group) => group.join(""))
  .toSorted();

await writeFile(
  resolve(import.meta.dirname, "../src/chinese-variants.json"),
  `${JSON.stringify(groups, null, 2)}\n`,
);
