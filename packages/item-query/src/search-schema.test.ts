import { describe, expect, it } from "vitest";

import { annotationColorsForName } from "@zotlit/db/domain";
import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";

import { describeQueryVocabulary } from "./schema.ts";
import { isSearchColumn } from "./search-matches.ts";

const { search } = describeQueryVocabulary();

describe("the search entry of the query catalog", () => {
  it("lists each key of the search text in the order of the engine", () => {
    expect(search.keys.map(({ name }) => name)).toEqual([...SEARCH_KEYS]);
  });

  it("gives forms that the search reads as one condition of their key", () => {
    const read = search.keys.flatMap(({ name, forms }) =>
      forms.map((form) => {
        const parsed = parseSearch(
          form.replaceAll(/<[^>]+>/g, "sample"),
          SEARCH_KEYS,
        );
        return {
          form,
          keys: parsed.tokens.flat().map((token) => token.name),
          terms: parsed.terms.length,
          unsupported: parsed.unsupported.length,
          key: name,
        };
      }),
    );
    expect(
      read.filter(
        ({ keys, terms, unsupported, key }) =>
          terms !== 0 ||
          unsupported !== 0 ||
          keys.length === 0 ||
          keys.some((name) => name !== key),
      ),
    ).toEqual([]);
  });

  it("names only colors that the engine knows", () => {
    const color = search.keys.find(({ name }) => name === "color")!;
    expect(
      color.values!.filter(
        (name) => annotationColorsForName(name).length === 0,
      ),
    ).toEqual([]);
  });

  it("names the search fields and the sort field relevance", () => {
    expect({
      fields: search.fields.map(({ path }) => [path, isSearchColumn(path)]),
      sort: search.sort.map(({ field }) => field),
    }).toEqual({
      fields: [
        ["matches", true],
        ["matchCount", true],
      ],
      sort: ["relevance"],
    });
  });
});
