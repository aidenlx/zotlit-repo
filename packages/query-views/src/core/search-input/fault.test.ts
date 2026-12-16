import { describe, expect, it } from "vitest";

import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";

import type { FaultView, SearchFault, Typing } from "./fault.ts";
import { FAULT_PAUSE_MS, faultView } from "./fault.ts";

const engineFault = (text: string): SearchFault => {
  const [part] = parseSearch(text, SEARCH_KEYS).unsupported;
  return {
    text,
    message: "The part of the search is not supported.",
    hint: "Write it in another way.",
    ...(part && { form: part.kind, span: { from: part.from, to: part.to } }),
  };
};

const noSpan = (text: string): SearchFault => ({
  text,
  message: `${text} is not a year or a span of years.`,
  hint: "Write the year as 2019.",
});

const typed = (msSinceKey: number): Typing => ({
  focused: true,
  keys: { _tag: "Typed", msSinceKey },
});

const typing = typed(100);

const row = (
  name: string,
  fault: SearchFault,
  [text, now, shows]: readonly [string, Typing, FaultView["_tag"]],
) => ({ name, fault, text, now, shows });

describe("faultView", () => {
  it.each<{
    readonly name: string;
    readonly fault: SearchFault;
    readonly text: string;
    readonly now: Typing;
    readonly shows: FaultView["_tag"];
  }>([
    row("no fault of this text", engineFault("tag:a OR ta"), [
      "tag:a OR tag",
      typing,
      "None",
    ]),
    row("a part before the end", engineFault("memory OR tag:x attention"), [
      "memory OR tag:x attention",
      typing,
      "Shown",
    ]),
    row(
      "a part at the end while the person types",
      engineFault("tag:theory OR ta"),
      ["tag:theory OR ta", typing, "Waiting"],
    ),
    row(
      "a part before an open quote at the end",
      {
        ...engineFault("tag:a OR tag:x"),
        text: 'tag:a OR tag:"',
        span: { from: 0, to: 13 },
      },
      ['tag:a OR tag:"', typing, "Waiting"],
    ),
    row(
      "the part that the parser gives for an open quote at the end",
      engineFault('tag:a OR tag:"'),
      ['tag:a OR tag:"', typing, "Waiting"],
    ),
    row(
      "a part at the end and a space after it",
      engineFault("tag:theory OR ta "),
      ["tag:theory OR ta ", typing, "Shown"],
    ),
    row("a part at the end after a pause", engineFault("tag:theory OR ta"), [
      "tag:theory OR ta",
      typed(FAULT_PAUSE_MS),
      "Shown",
    ]),
    row("a part at the end after Enter", engineFault("tag:theory OR ta"), [
      "tag:theory OR ta",
      { focused: true, keys: { _tag: "Idle" } },
      "Shown",
    ]),
    row(
      "a part at the end in a field with no focus",
      engineFault("tag:theory OR ta"),
      [
        "tag:theory OR ta",
        { focused: false, keys: { _tag: "Typed", msSinceKey: 0 } },
        "Shown",
      ],
    ),
    row(
      "a fault with no part while the person types the last word",
      noSpan("year:2015."),
      ["year:2015.", typing, "Waiting"],
    ),
    row("a fault with no part and a space at the end", noSpan("year:2015. "), [
      "year:2015. ",
      typing,
      "Shown",
    ]),
  ])("$name", ({ fault, text, now, shows }) => {
    expect(faultView(fault, text, now)._tag).toBe(shows);
  });

  it("gives the time until a waiting fault shows", () => {
    expect(
      faultView(
        engineFault("tag:theory OR ta"),
        "tag:theory OR ta",
        typed(300),
      ),
    ).toEqual({ _tag: "Waiting", showsIn: FAULT_PAUSE_MS - 300 });
  });
});
