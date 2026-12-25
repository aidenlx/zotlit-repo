import { expect, it } from "vitest";

import type { SearchHit, SearchKind } from "./search.ts";
import { shownHits } from "./shown-hits.ts";

const hit = (kind: SearchKind, itemID: number): SearchHit => ({
  kind,
  key: `${kind} ${itemID}`,
  libraryID: 1,
  itemID,
  attachmentID: null,
  parentItemID: 1,
});
const item = hit("item", 1);
const abstract = hit("abstract", 1);
const [a, b, c, d] = [2, 3, 4, 5].map((id) => hit("annotation", id)) as [
  SearchHit,
  SearchHit,
  SearchHit,
  SearchHit,
];
const [page, nextPage] = [
  { ...hit("page", 9), pageIndex: 6 },
  { ...hit("page", 9), pageIndex: 2 },
];
const insidePage: SearchHit = { ...page, inside: true };
const insideAnnotation: SearchHit = { ...c, inside: true };

it.for<{
  what: string;
  hits: SearchHit[];
  copies?: SearchHit[];
  limit?: number;
  shown: SearchHit[];
}>([
  {
    what: "the item record with no place of the limit",
    hits: [item, a, b, c, d],
    shown: [item, a, b, c],
  },
  {
    what: "the best page in the third place after many annotations",
    hits: [item, a, b, c, abstract, page, nextPage],
    shown: [item, a, b, page],
  },
  {
    what: "the same first matches in a longer list, and then the others in their order",
    hits: [a, b, c, abstract, page, nextPage],
    limit: 23,
    shown: [a, b, page, c, abstract, nextPage],
  },
  {
    what: "a page with only letters inside a word after the annotations with the word",
    hits: [a, b, c, insidePage],
    shown: [a, b, c],
  },
  {
    what: "a page with only letters inside a word in the third place after many annotations of the same way",
    hits: [a, b, insideAnnotation, d, insidePage],
    shown: [a, b, insidePage],
  },
  {
    what: "each hit in its order when a page is one of the first",
    hits: [a, page, nextPage],
    shown: [a, page, nextPage],
  },
  {
    what: "no copy of an annotation, also with a free place",
    hits: [a, b, page],
    copies: [b],
    shown: [a, page],
  },
  {
    what: "the copies after all other matches of a longer list",
    hits: [a, b, c, page],
    copies: [b],
    limit: 23,
    shown: [a, c, page, b],
  },
])("shows $what", ({ hits, copies = [], limit = 3, shown }) => {
  const listed = shownHits(
    hits,
    new Set(copies.map(({ itemID }) => itemID)),
    limit,
  );
  expect(listed).toEqual(shown);
});
