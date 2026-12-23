import { expect, it } from "vitest";

import { collectionHits, toggled, treeRows } from "./collections.ts";

const collection = (path: string, papers: number) => ({
  path: path.split("/"),
  value: path,
  papers,
});

const COLLECTIONS = [
  collection("Thesis/Chapter 10", 1),
  collection("Thesis/Chapter 2/Memory", 2),
  collection("Reading", 9),
  collection("Thesis", 5),
  collection("Thesis/Chapter 2", 3),
];

const drawn = (rows: ReturnType<typeof treeRows>) =>
  rows.map(
    ({ name, depth, expanded }) =>
      `${"  ".repeat(depth)}${expanded === null ? "" : expanded ? "- " : "+ "}${name}`,
  );

it("opens the first level of the tree, then what the person opens and closes", () => {
  const first = treeRows(COLLECTIONS, null);
  expect(drawn(first)).toEqual([
    "Reading",
    "- Thesis",
    "  + Chapter 2",
    "  Chapter 10",
  ]);
  const opened = toggled(first, first[2]!.id, null);
  const second = treeRows(COLLECTIONS, opened);
  expect(drawn(second)).toEqual([
    "Reading",
    "- Thesis",
    "  - Chapter 2",
    "    Memory",
    "  Chapter 10",
  ]);
  expect(
    drawn(treeRows(COLLECTIONS, toggled(second, second[1]!.id, opened))),
  ).toEqual(["Reading", "+ Thesis"]);
});

it("finds a collection at any depth by its name, then by its path", () => {
  const found = (typed: string) =>
    collectionHits(COLLECTIONS, typed).map(
      ({ collection: { value } }) => value,
    );
  expect(found("mem")).toEqual(["Thesis/Chapter 2/Memory"]);
  expect(found("chapter")).toEqual([
    "Thesis/Chapter 2",
    "Thesis/Chapter 10",
    "Thesis/Chapter 2/Memory",
  ]);
  expect(found("thesis/chapter 2")).toEqual([
    "Thesis/Chapter 2",
    "Thesis/Chapter 2/Memory",
  ]);
});
