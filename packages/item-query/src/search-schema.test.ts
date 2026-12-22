import { describe, expect, it } from "vitest";

import { annotationColorsForName } from "@zotlit/db/domain";
import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";

import { describeQueryVocabulary } from "./schema.ts";

const { search } = describeQueryVocabulary();

describe("the search entry of the query catalog", () => {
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
});
