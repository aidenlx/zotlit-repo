import { describe, expect, it, onTestFinished } from "vitest";

import { planItemFilter } from "@zotlit/item-query";
import reports from "@zotlit/item-query/diagnostic-reports.json" with { type: "json" };
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import chinese from "@zotlit/plugin-messages/zh-CN.json" with { type: "json" };

import { readerText } from "./reader-diagnostic.ts";

function shown(filter: string): string {
  const planned = planItemFilter(filter);
  if ("matches" in planned) throw new Error(`No fault in ${filter}`);
  return readerText(planned);
}

describe("the text of a fault in a filter", () => {
  it.each([
    [
      'title.includes("x")',
      "includes does not work on text. You can use isEmpty, lower, fold, startsWith, endsWith, contains, icontains, containsAny, containsAll, trim, title, repeat, reverse, slice, replace, split.",
    ],
    ["tags.max()", "Write max as max(...values)."],
    [
      "title.contains()",
      "contains has the wrong number of values. Write it as title.contains(text).",
    ],
    [
      "title.startsWith(1)",
      "Value 1 of startsWith must be text, not a number.",
    ],
    [
      "title * 2 > 10",
      "* does not work between text and a number. To use text as a number or a date, write number(…) or date(…) around it.",
    ],
    [
      'itemType == "book" AND date.year > 2010',
      'Possible corrections: itemType == "book" && date.year > 2010.',
    ],
    ['title.contains("x"', "Add the missing )."],
    [
      "title.matches(/(unclosed/)",
      "The regular expression /(unclosed/ is not valid. A parenthesis has no partner.",
    ],
  ])("of %s", (filter, text) => {
    expect(shown(filter)).toContain(text);
  });

  it("holds no English sentence of the engine in another language", () => {
    runtime.install(chinese as Parameters<typeof runtime.install>[0]);
    onTestFinished(() => runtime.reset());
    const texts = reports.flatMap(({ request }) => {
      const { filter } = request as { filter?: string };
      const planned = filter === undefined ? null : planItemFilter(filter);
      return planned && "code" in planned ? [readerText(planned)] : [];
    });
    expect(texts.length).toBeGreaterThan(40);
    expect(
      texts.filter((text) => /\b(?:the|takes|where|such as|an?) /u.test(text)),
    ).toEqual([]);
    expect(texts.filter((text) => !/\p{sc=Han}/u.test(text))).toEqual([]);
  });
});
