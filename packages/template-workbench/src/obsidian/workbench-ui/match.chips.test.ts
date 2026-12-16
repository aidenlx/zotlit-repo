import { expect, it } from "vitest";

import { chipLabel, chipValues } from "./match.chips.tsx";

it("keeps the value of a choice that a person types or picks by its name, in any letter case", () => {
  const colors = [
    ["red", "红色"],
    ["yellow", "Yellow"],
  ] as const;
  expect(chipValues(["红色", "YELLOW", "red", "#ff6666"], colors)).toEqual([
    "red",
    "yellow",
    "#ff6666",
  ]);
});

it("shows the name of a choice on its chip, and a value with no choice as it is", () => {
  const label = chipLabel([
    ["red", "红色"],
    ["journalArticle", "Journal Article"],
  ]);
  expect(["red", "journalArticle", "#ff6666"].map(label)).toEqual([
    "红色",
    "Journal Article",
    "#ff6666",
  ]);
  expect(chipLabel(undefined)("Thesis/Methods")).toBe("Thesis/Methods");
});
