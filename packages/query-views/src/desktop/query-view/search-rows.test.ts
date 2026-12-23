import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import { topLevelParts } from "@zotlit/filter-expression";
import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/item-query";
import {
  annotationFields,
  filterFields,
  formatFilterRow,
  formatOneAnnotation,
  parseFilterRow,
  parseOneAnnotation,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";

import {
  FIXTURE_LIBRARY,
  openSearchDatabase,
  searchReads,
} from "#__fixtures__/item-query/search-scenario.ts";

const SEARCHES: Readonly<Record<string, readonly string[]>> = {
  tag: [
    "tag:methods",
    "-tag:methods",
    "tag:to-read",
    "-tag:to-read",
    "tag:to-read OR tag:methods",
    "tag:to-read tag:methods",
  ],
  author: [
    "author:lovelace",
    "-author:lovelace",
    "author:lovelace OR author:hopper",
    "author:lovelace author:hopper",
  ],
  year: [
    "year:2019",
    "-year:2019",
    "year:2019,2020",
    "-year:2019,2020",
    "year:2019 OR year:2020",
    "year:2019..2021",
    "-year:2019..2021",
    "year:2021..2019",
    "year:2022..",
    "-year:2022..",
    "year:..2019",
    "-year:..2019",
    "year:2019,2020..2021",
  ],
  type: [
    "type:book",
    "-type:book",
    "type:book,report",
    "-type:book,report",
    "type:book OR type:report",
  ],
  collection: [
    "collection:Thesis/Methods",
    "-collection:Thesis/Methods",
    "collection:methods",
    "-collection:methods",
    "collection:thesis OR collection:Teaching",
    "collection:methods OR collection:old",
    "collection:thesis collection:Teaching",
  ],
  color: [
    "color:red",
    "-color:red",
    "color:red,yellow",
    "-color:red,yellow",
    "color:red OR color:yellow",
    "color:#ff6666",
    "-color:#ff6666",
    "color:#ff6666,#ffd400",
    "color:red,#ff6666",
    "color:red tag:methods",
    "color:red,yellow tag:to-read tag:methods",
    "color:#ff6666 tag:methods OR tag:to-read",
  ],
};

const CODE: readonly (readonly [
  name: string,
  is: (part: string) => boolean,
])[] = [
  [
    "a list of years with a span",
    (part) => part.includes(" || ") && part.includes(" && "),
  ],
  [
    "color names mixed with hex values",
    (part) => /colorName == /u.test(part) && /\bcolor == /u.test(part),
  ],
  ["a negated list", (part) => part.startsWith("!(") && part.includes(" || ")],
];

describe.skipIf(FIXTURE_LIBRARY === null)(
  "the filter of a search as filter rows",
  () => {
    it.effect(
      "gives a row, or a group about one annotation, for each part of the filter, which writes the text of the engine again, except the parts of code that this test names",
      () =>
        Effect.gen(function* () {
          using database = openSearchDatabase();
          const reads = yield* searchReads(database.db);
          const wrong: unknown[] = [];
          const named = new Set<string>();
          let rows = 0;
          let groups = 0;
          for (const dataset of [ITEMS, ATTACHMENTS, ANNOTATIONS])
            for (const word of ["", "review "])
              for (const [key, searches] of Object.entries(SEARCHES))
                for (const conditions of searches) {
                  const search = word + conditions;
                  const { exit } = yield* reads.query(dataset, {
                    search,
                    fields: [],
                    limit: 1,
                  });
                  if (Exit.isFailure(exit)) {
                    wrong.push({ search, failure: String(exit.cause) });
                    continue;
                  }
                  const filter = exit.value.search?.filter ?? null;
                  if (filter === null) {
                    wrong.push({ search, filter });
                    continue;
                  }
                  const fields = filterFields(dataset.id, {
                    search: word !== "",
                  });
                  for (const part of topLevelParts(filter)) {
                    const group = parseOneAnnotation(part);
                    if (group !== null) {
                      const inside = annotationFields(dataset.id);
                      const written = group.map((text) => {
                        const row = parseFilterRow(text, inside);
                        return row && formatFilterRow(row, inside);
                      });
                      const texts = written.flatMap((text) => text ?? []);
                      if (
                        texts.length !== group.length ||
                        formatOneAnnotation(texts) !== part
                      )
                        wrong.push({ search, part, written });
                      else groups++;
                      continue;
                    }
                    const code = CODE.find(([, is]) => is(part))?.[0];
                    const row = parseFilterRow(part, fields);
                    const at = { dataset: dataset.id, key, search, part };
                    if (code !== undefined) {
                      named.add(code);
                      if (row !== null) wrong.push({ ...at, code, row });
                    } else if (row === null) wrong.push({ ...at, row });
                    else if (formatFilterRow(row, fields) !== part)
                      wrong.push({
                        ...at,
                        written: formatFilterRow(row, fields),
                      });
                    else rows++;
                  }
                }
          expect(wrong).toEqual([]);
          expect([...named].toSorted()).toEqual(
            CODE.map(([name]) => name).toSorted(),
          );
          expect(rows).toBeGreaterThan(200);
          expect(groups).toBe(6);
        }).pipe(Effect.scoped),
      600_000,
    );
  },
);
