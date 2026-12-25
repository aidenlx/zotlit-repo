import { expect, it } from "vitest";

import type { QuerySearch } from "@zotlit/item-query";

import { shortWord } from "./short-word.ts";

const READY = { _tag: "Ready", updating: false } as const;

it("offers a match inside a longer word only for a word with no hyphen, and one number where both are the same", () => {
  const short = (letters: number | undefined, ...words: string[]) =>
    shortWord({
      terms: words.map((text) => [
        {
          text: text.replace(/^-/u, ""),
          quoted: false,
          excluded: text.startsWith("-"),
        },
      ]),
      indexes: [
        { index: "items", state: READY, cut: false },
        {
          index: "units",
          state: READY,
          cut: false,
          ...(letters !== undefined && { wordStartLetters: letters }),
        },
      ] satisfies QuerySearch["indexes"],
    });
  expect({
    "no short word": short(undefined, "memory"),
    "a computer": short(3, "ob"),
    "a phone": short(4, "ob"),
    "a word with a hyphen": short(4, "x-ray"),
    "an excluded word beside it": short(4, "x-ray", "-ob"),
    "a word with no hyphen beside it": short(4, "x-ray", "ob"),
  }).toEqual({
    "no short word": null,
    "a computer": { _tag: "Start", letters: 3, inside: 4 },
    "a phone": { _tag: "Inside", letters: 4 },
    "a word with a hyphen": { _tag: "Hyphen", letters: 4 },
    "an excluded word beside it": { _tag: "Hyphen", letters: 4 },
    "a word with no hyphen beside it": { _tag: "Inside", letters: 4 },
  });
});
