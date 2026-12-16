import { expect, it } from "vitest";

import { inputSuggestionOptions } from "./match.input.tsx";

it("offers the values whose name or hint holds the typed words, ignoring accents", () => {
  const values = ["Müller", "Łódź", "Doe"];
  const hint = (value: string) => (value === "Doe" ? "Straße" : null);
  const ids = (query: string) =>
    inputSuggestionOptions(values, query, { hint }).map(({ id }) => id);
  expect(ids("muller")).toEqual(["Müller"]);
  expect(ids("lodz")).toEqual(["Łódź"]);
  expect(ids("strasse")).toEqual(["Doe"]);
  expect(ids("")).toEqual(values);
});

it("shows and finds a value by its name", () => {
  const names: Record<string, string> = { red: "红色", yellow: "黄色" };
  const options = inputSuggestionOptions(["red", "yellow"], "红", {
    label: (value) => names[value]!,
  });
  expect(options.map(({ id, label }) => [id, label])).toEqual([
    ["red", "红色"],
  ]);
});
