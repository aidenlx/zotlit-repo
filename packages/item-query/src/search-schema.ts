import type { AnnotationColorName } from "@zotlit/db";
import { UNIT_TERMS } from "@zotlit/db/search/limits";
import { SEARCH_KEYS } from "@zotlit/shared/search-string";
import type { SearchKey } from "@zotlit/shared/search-string";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type { ItemQueryErrorCode } from "./error.ts";
import { SEARCH_FORMS } from "./request.ts";
import {
  FIELD_ORDER,
  MATCHES_SHOWN,
  SNIPPET_LENGTH,
} from "./search-matches.ts";
import { SEARCH_KINDS } from "./search.ts";

/** The color names of ZotLit that a color condition takes. */
export const SEARCH_COLOR_NAMES = Object.keys({
  yellow: true,
  red: true,
  green: true,
  blue: true,
  purple: true,
  magenta: true,
  orange: true,
  gray: true,
  plum: true,
} satisfies Record<AnnotationColorName, true>);

interface KeySchema {
  /** The unit that the condition tests (ADR 0138 rule 7). */
  readonly level: "paper" | "annotation" | "paper-or-annotation";
  /** True: the value takes a list with commas that means one of them. */
  readonly list: boolean;
  readonly forms: readonly string[];
  /** The closed set of names, or null. */
  readonly values: readonly string[] | null;
  readonly description: string;
}

const KEYS: Readonly<Record<SearchKey, KeySchema>> = {
  tag: {
    level: "paper-or-annotation",
    list: false,
    forms: ["tag:<name>", 'tag:"<name with a space>"'],
    values: null,
    description:
      "The whole name of a tag of the paper, of one of its files or of the annotation; letter case and accents do not count.",
  },
  author: {
    level: "paper",
    list: false,
    forms: ["author:<name>", 'author:"<given name> <family name>"'],
    values: null,
    description:
      "A creator of the paper whose name has each word of the value as a whole word, in any order; letter case and accents do not count.",
  },
  year: {
    level: "paper",
    list: true,
    forms: [
      "year:2019",
      "year:2015..2019",
      "year:2015..",
      "year:..1990",
      "year:2019,2021",
    ],
    values: null,
    description:
      "The year of the paper: one year, a span of years with .., or a list with commas.",
  },
  type: {
    level: "paper",
    list: true,
    forms: [
      "type:journalArticle",
      'type:"Journal Article"',
      "type:book,bookSection",
    ],
    values: ITEM_TYPES.map(({ name }) => name),
    description:
      "The item type of the paper: its name or the label that Zotero shows in English or in Chinese; letter case, spaces and - do not count.",
  },
  collection: {
    level: "paper",
    list: false,
    forms: ["collection:<name>", "collection:Thesis/Methods"],
    values: null,
    description:
      "A collection at any depth whose path ends with the value at a /, with its subcollections; letter case and accents do not count.",
  },
  color: {
    level: "annotation",
    list: true,
    forms: ["color:yellow", "color:#ff6666", "color:red,yellow"],
    values: SEARCH_COLOR_NAMES,
    description:
      "The color of the annotation: a color name of ZotLit or a hex value with or without #.",
  },
};

/** The search argument of ZotLit Query (ADR 0138), for the catalog: its units, keys, operators, fields and sort. */
export const SEARCH_SCHEMA = {
  argument: "search",
  units: SEARCH_KINDS.map((kind) => ({ kind, fields: FIELD_ORDER[kind] })),
  terms: UNIT_TERMS,
  keys: SEARCH_KEYS.map((name) => ({ name, ...KEYS[name] })),
  operators: [
    {
      text: '"<words>"',
      description: "A phrase: the words next to each other, in this order.",
    },
    {
      text: "-",
      description:
        "Before a word, it removes the units that hold the word; before a condition, it excludes what the condition finds.",
    },
    {
      text: "OR",
      description:
        "In capitals, as a word of its own, between two words or phrases, or two conditions of one key: one of them; a chain a OR b OR c is one group.",
    },
    {
      text: "( )",
      description:
        "Parentheses with an OR inside them or beside them hold one group; each other parenthesis is a part of its word.",
    },
  ],
  fields: [
    {
      path: "matches",
      type: "list",
      element: {
        kind: SEARCH_KINDS,
        key: "string",
        field: "string",
        pageLabel: "string, for an annotation with a page label",
        snippet: `string of ${SNIPPET_LENGTH} characters at most`,
        ranges: "list of [start, end] UTF-16 offsets in the snippet",
      },
      description: `The best ${MATCHES_SHOWN} matches of the row, best first; it needs a word in the search and works only in fields.`,
    },
    {
      path: "matchCount",
      type: "number",
      description:
        "The number of matches of the row; it needs a word in the search and works only in fields.",
    },
  ],
  sort: [
    {
      field: "relevance",
      description:
        "The order of how well the rows match the words of the search, and the default sort of a search with a word.",
    },
  ],
  codes: [
    "invalid-search",
    "matches-without-search",
    "relevance-without-search",
  ] satisfies ItemQueryErrorCode[],
  forms: Object.keys(SEARCH_FORMS),
};
