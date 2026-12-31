import { expect, it } from "vitest";

import type { ReaderDiagnosticSource } from "./reader-diagnostic.ts";
import { readerDiagnostic, readerText } from "./reader-diagnostic.ts";

function shown(source: ReaderDiagnosticSource): string[] {
  const { excerpt } = readerDiagnostic(source);
  if (!excerpt) return [];
  return [excerpt.line, " ".repeat(excerpt.from) + "^".repeat(excerpt.length)];
}

it("puts the caret under the fault after a quoted string, in the shown text", () => {
  const before = 'tags.contains("figure") && title == "a" && ';
  expect(
    shown({
      code: "unknown-field",
      message: "colourName is not a field of Annotations.",
      hint: "Use colorName.",
      excerpt: { before, at: "colourName", after: ' == "yellow"' },
    }),
  ).toEqual([
    'tags.contains("figure") && title == "a" && colourName == "yellow"',
    `${" ".repeat(before.length)}${"^".repeat("colourName".length)}`,
  ]);
});

it("puts one caret at the end of the filter where the fault is its end", () => {
  const before = 'tags.contains("figure") && place !=';
  const source = {
    code: "invalid-filter",
    message: "The text ends too early.",
    hint: "",
    excerpt: { before, at: "", after: "" },
  };
  expect(shown(source)).toEqual([before, `${" ".repeat(before.length)}^`]);
});

it("shows only the line of the text that holds the fault", () => {
  expect(
    shown({
      code: "unknown-field",
      message: "nope is not a field of Items.",
      hint: "",
      excerpt: {
        before: "title != null\n&& ",
        at: "nope",
        after: " > 1\n|| x",
      },
    }),
  ).toEqual(["&& nope > 1", "   ^^^^"]);
});

it("keeps a hint that adds to the message", () => {
  expect(
    readerDiagnostic({
      code: "wrong-argument-type",
      message:
        "Argument 1 of contains is number; contains takes a string there.",
      hint: "Call contains(value: string).",
      suggestions: [],
    }).sentence,
  ).toBe(
    "Argument 1 of contains is number; contains takes a string there. Call contains(value: string).",
  );
  expect(
    readerDiagnostic({
      code: "query-failed",
      message: "The database is locked.",
      hint: "",
    }).sentence,
  ).toBe("The database is locked.");
});

it("names every correction ZotLit Query gives, after the sentence", () => {
  expect(
    readerText({
      code: "unknown-field",
      message: "year is not a field of Items.",
      hint: "Choose a matching field, such as date.year.",
      suggestions: ["date.year", "issueDate.year", "filingDate.year"],
    }),
  ).toBe(
    "year is not a field of Items. Choose a matching field, such as date.year. Possible corrections: date.year, issueDate.year, filingDate.year.",
  );
});
