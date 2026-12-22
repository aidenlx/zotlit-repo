import { expect, it } from "vitest";

import { inputSuggestionOptions } from "./match.input.tsx";

it("shows and finds a value by its name", () => {
  const names: Record<string, string> = { red: "红色", yellow: "黄色" };
  const options = inputSuggestionOptions(["red", "yellow"], "红", {
    label: (value) => names[value]!,
  });
  expect(options.map(({ id, label }) => [id, label])).toEqual([
    ["red", "红色"],
  ]);
});
