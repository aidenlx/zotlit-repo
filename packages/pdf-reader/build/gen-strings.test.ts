import { describe, expect, it } from "vitest";

import { stringsModule } from "./gen-strings.ts";

const plural = {
  declarations: [
    "input current",
    "input total",
    "local totalPlural = total: plural",
  ],
  selectors: ["totalPlural"],
  match: {
    "totalPlural=one": "{current} of {total} match",
    "totalPlural=*": "{current} of {total} matches",
  },
};

const generate = (pdf_reader_count: unknown) =>
  stringsModule({ pdf_reader_count, other_name: "Other" });

it("writes the reader messages, with the count that chooses a plural form", () => {
  expect(generate([plural])).toBe(`const strings = {
  "pdf_reader_count": {
    "count": "total",
    "one": "{current} of {total} match",
    "other": "{current} of {total} matches"
  }
} as const;

export type ReaderStringKey = keyof typeof strings;

export type EnglishText =
  | string
  | { readonly count: string; readonly one: string; readonly other: string };

export const englishStrings: Readonly<Record<ReaderStringKey, EnglishText>> = strings;
`);
});

describe("refuses a message that the English formatter cannot show", () => {
  it.each([
    ["an object without the array", plural],
    [
      "a formatter other than plural",
      [
        {
          ...plural,
          declarations: ["input total", "local totalPlural = total: number"],
        },
      ],
    ],
    [
      "a form for an exact count",
      [{ ...plural, match: { "totalPlural=0": "None", ...plural.match } }],
    ],
  ])("%s", (_name, message) => {
    expect(() => generate(message)).toThrow("pdf_reader_count");
  });
});
