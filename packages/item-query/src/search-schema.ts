import type { AnnotationColorName } from "@zotlit/db";
import {
  COMMON_WORD_SHARE,
  SHORT_WORD,
  UNIT_TERMS,
} from "@zotlit/db/search/limits";
import { SEARCH_KEYS } from "@zotlit/shared/search-string";
import type { SearchKey } from "@zotlit/shared/search-string";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type { ItemQueryErrorCode } from "./error.ts";
import { SEARCH_FORMS } from "./plain-diagnostic.ts";
import { FIELD_ORDER, SNIPPET_LENGTH } from "./search-matches.ts";
import { SEARCH_KEY_LEVELS, SEARCH_KINDS } from "./search.ts";
import { OTHER_MATCHES_SHOWN } from "./shown-hits.ts";

export const SNIPPET_TEXT = `${SNIPPET_LENGTH} characters of the field at most, with … at each side that is cut`;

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
  readonly list: boolean;
  readonly forms: readonly string[];
  readonly values: readonly string[] | null;
  readonly description: string;
}

const KEYS: Readonly<Record<SearchKey, KeySchema>> = {
  tag: {
    list: false,
    forms: ["tag:<name>", 'tag:"<name with a space>"'],
    values: null,
    description:
      "The whole name of a tag of the paper, of one of its files or of the annotation; letter case and accents do not count.",
  },
  author: {
    list: false,
    forms: ["author:<name>", 'author:"<given name> <family name>"'],
    values: null,
    description:
      "A creator of the paper whose name has each word of the value as a whole word, in any order; letter case and accents do not count.",
  },
  year: {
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
    list: false,
    forms: ["collection:<name>", "collection:Thesis/Methods"],
    values: null,
    description:
      "A collection at any depth whose path ends with the value at a /, with its subcollections; letter case and accents do not count.",
  },
  color: {
    list: true,
    forms: ["color:yellow", "color:#ff6666", "color:red,yellow"],
    values: SEARCH_COLOR_NAMES,
    description:
      "The color of the annotation: a color name of ZotLit or a hex value with or without #.",
  },
  cites: {
    list: false,
    forms: ["cites:<citation key>", "cites:<Zotero item key>"],
    values: null,
    description:
      "The papers of the library whose PDF cites this paper. The value is its whole citation key or its Zotero item key; letter case does not count.",
  },
  citedby: {
    list: false,
    forms: ["citedby:<citation key>", "citedby:<Zotero item key>"],
    values: null,
    description:
      "The papers of the library that the PDF of this paper cites. The value is its whole citation key or its Zotero item key; letter case does not count.",
  },
};

export const SEARCH_SCHEMA = {
  argument: "search",
  units: SEARCH_KINDS.map((kind) => ({ kind, fields: FIELD_ORDER[kind] })),
  terms: UNIT_TERMS,
  keys: SEARCH_KEYS.map((name) => ({
    name,
    level: SEARCH_KEY_LEVELS[name],
    ...KEYS[name],
  })),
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
        snippet: `string of ${SNIPPET_TEXT}`,
        ranges: "list of [start, end] UTF-16 offsets in the snippet",
      },
      description: `The match in the item record, then the first ${OTHER_MATCHES_SHOWN} other matches of the row: the matches in annotations with the best first, then the matches in child notes with the best first, then the match in the abstract. The matches by letters inside a longer word come after the others. For one word of at most ${SHORT_WORD} letters, the matches with the whole word come first when it is in at least ${COMMON_WORD_SHARE * 100}% of the texts that match. Annotations of a paper with the same type, text, comment and position give one match in this list; it needs a word in the search and works only in fields.`,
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
