#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { dictionary, OPENCC_COMMIT } from "@zotlit/shared/__fixtures__/opencc";

/** `foldChinese` keeps the length of its text, so a character with two UTF-16 units has no place in the table. */
const isOneUnit = (character: string) => character.length === 1;

const groupOf = new Map<string, Set<string>>();
const join = (one: string, other: string) => {
  const group = groupOf.get(one) ?? new Set([one]);
  for (const member of groupOf.get(other) ?? [other]) group.add(member);
  for (const member of group) groupOf.set(member, group);
};

const simplified = await dictionary("TSCharacters");
for (const entries of [
  simplified,
  await dictionary("STCharacters"),
  await dictionary("TWVariants"),
  await dictionary("HKVariants"),
])
  for (const [character, forms] of entries)
    for (const form of forms) join(character, form);

const simplifiedForms = new Set(simplified.values().map(([first]) => first));
const groups = [...new Set(groupOf.values())]
  .map((group) =>
    [...group]
      .filter(isOneUnit)
      .toSorted()
      .toSorted(
        (a, b) =>
          Number(simplifiedForms.has(b)) - Number(simplifiedForms.has(a)),
      ),
  )
  .filter(({ length }) => length > 1)
  .map((group) => group.join(""))
  .toSorted();

const out = resolve(
  import.meta.dirname,
  "../../search-tokenizer/src/chinese-variants.json",
);
await writeFile(out, `${JSON.stringify(groups, null, 2)}\n`);
console.log(
  `${groups.length} groups of characters from OpenCC ${OPENCC_COMMIT}`,
);
