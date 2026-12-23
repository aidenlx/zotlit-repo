import { expect, it } from "vitest";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { planFilter } from "./filter-plan.ts";
import { planItemFilter } from "./item-filter.ts";
import type { QueryItemSeed } from "./item-seed.ts";
import { queryItemFrom } from "./item-seed.ts";
import { keyFilter, LITERAL_BYTES } from "./literal-limit.ts";

it.each([
  ["tags.contains", "value"],
  ["title.containsAny", "texts"],
])(
  "names the parameter of %s for an oversized literal",
  (method, parameter) => {
    const result = planFilter(`${method}("${"a".repeat(LITERAL_BYTES + 1)}")`);
    expect(result).toMatchObject({
      code: "invalid-filter",
      reason: ["literal", `${parameter} of ${method.split(".")[1]}()`],
    });
  },
);

const paper = (key: string, groupID: number | null): QueryItemSeed => ({
  scan: {
    itemID: 1,
    key,
    itemType: "book",
    dateAdded: null,
    dateModified: null,
  },
  groupID,
  fields: {},
  custom: {},
  customFieldNames: [],
  creators: [],
  tags: [],
  collections: [],
});

const GROUP = 12345678;
const mostInOneList = (groupID: number | null) =>
  Math.floor(
    (LITERAL_BYTES - "[]".length + ",".length) /
      `"${formatIndexedKey("ABCD2345", groupID)}",`.length,
  );

it.each([
  { selection: "no paper", count: 0, groupID: null, lists: 1 },
  {
    selection: "the most papers of one list",
    count: mostInOneList(null),
    groupID: null,
    lists: 1,
  },
  {
    selection: "one paper more",
    count: mostInOneList(null) + 1,
    groupID: null,
    lists: 2,
  },
  {
    selection: "the most group papers of one list",
    count: mostInOneList(GROUP),
    groupID: GROUP,
    lists: 1,
  },
  {
    selection: "one group paper more",
    count: mostInOneList(GROUP) + 1,
    groupID: GROUP,
    lists: 2,
  },
])(
  "selects $selection ($count) and the opposite with $lists list(s)",
  ({ count, groupID, lists }) => {
    const chosen = Array.from({ length: count }, (_, at) =>
      String(at).padStart(8, "0"),
    );
    const keys = chosen.map((key) => formatIndexedKey(key, groupID));
    const found = (filter: string) => {
      const planned = planItemFilter(filter);
      if ("code" in planned) throw new Error(planned.message);
      return [...chosen, "OTHER222"].filter((key) =>
        planned.matches(queryItemFrom(paper(key, groupID))),
      );
    };
    const filter = keyFilter("indexedKey", keys);
    expect(filter.match(/\.contains\(/g)).toHaveLength(lists);
    expect(found(filter)).toEqual(chosen);
    expect(found(keyFilter("indexedKey", keys, { except: true }))).toEqual([
      "OTHER222",
    ]);
  },
);
