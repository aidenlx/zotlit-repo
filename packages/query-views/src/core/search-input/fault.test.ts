import { describe, expect, it } from "vitest";

import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import chinesePack from "@zotlit/plugin-messages/zh-CN.json";
import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";

import type { FaultView, SearchFault, Typing } from "./fault.ts";
import { FAULT_PAUSE_MS, faultText, faultView } from "./fault.ts";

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

const inBothLocales = (fault: SearchFault) => {
  const english = faultText(fault);
  try {
    runtime.install(chinesePack as Parameters<typeof runtime.install>[0]);
    return [english, faultText(fault)];
  } finally {
    runtime.reset();
  }
};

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

describe("faultText", () => {
  it.each([
    [
      "memory OR tag:x attention",
      "“memory OR tag:x” joins a word and a condition with OR. OR joins words, such as memory OR attention, or conditions of one key, such as tag:a OR tag:b.",
      "“memory OR tag:x”用 OR 连接了一个词和一个条件。OR 只能连接词语，如 memory OR attention，或同一个键的条件，如 tag:a OR tag:b。",
    ],
    [
      "author:(Posner OR Petersen) memory",
      "“author:(Posner OR Petersen)” has one key for several values. Write author:Posner OR author:Petersen, with the key before each value.",
      "“author:(Posner OR Petersen)”中一个键对应了多个值。请写成 author:Posner OR author:Petersen，在每个值前都写上键。",
    ],
    [
      "exact tag:x OR author:y",
      "“tag:x OR author:y” joins conditions of two keys with OR. OR joins conditions of one key, such as tag:a OR tag:b.",
      "“tag:x OR author:y”用 OR 连接了两个不同键的条件。OR 只能连接同一个键的条件，如 tag:a OR tag:b。",
    ],
    [
      "exact OR -excerpt",
      "“exact OR -excerpt” has a - in an OR. Remove the -, or put the excluded word outside the OR, such as memory OR attention -survey.",
      "“exact OR -excerpt”在 OR 中用了 -。请去掉 -，或把要排除的词写在 OR 之外，如 memory OR attention -survey。",
    ],
    [
      "(exact OR excerpt memory)",
      "“(exact OR excerpt memory)” holds more than the terms of its OR. Put only the terms that OR joins in the parentheses, such as (memory OR attention) author:Posner.",
      "“(exact OR excerpt memory)”的括号中除了 OR 连接的内容还有别的。括号中只放 OR 连接的词语或条件，如 (memory OR attention) author:Posner。",
    ],
    [
      "((exact OR excerpt))",
      "“((exact OR excerpt))” has parentheses inside parentheses. Write one level of parentheses, such as (a OR b OR c).",
      "“((exact OR excerpt))”在括号中又套了括号。只写一层括号，如 (a OR b OR c)。",
    ],
    [
      "memory -(exact excerpt)",
      "“-(exact excerpt)” has a - before parentheses. To remove each match that has one of these words, put - before each word, such as -memory -attention.",
      "“-(exact excerpt)”在括号前用了 -。要去掉含有其中任一词的每个匹配，请在每个词前加 -，如 -memory -attention。",
    ],
  ])(
    "names the part of %j and the form to write, in English and in Chinese",
    (text, english, chinese) => {
      expect(inBothLocales(engineFault(text))).toEqual([english, chinese]);
    },
  );

  it.each([
    [
      "memory year:20x",
      "“year:20x” is not a year or a span of years. Write the year as 2019, 2015..2019, 2015.. or ..1990.",
      "“year:20x”不是年份或年份范围。请写成 2019、2015..2019、2015.. 或 ..1990。",
    ],
    [
      "-climate -model",
      "Each word has a - before it, so the search has no word to find. Add a word without -, such as climate -model.",
      "每个词前都有 -，搜索中没有要查找的词。请加一个不带 - 的词，如 climate -model。",
    ],
    [
      "author:Posner -memory",
      "A word with - before it needs a word to find, and conditions alone are not enough. Add a word without -, such as author:Posner attention -memory.",
      "带 - 的词需要一个要查找的词，只有条件还不够。请加一个不带 - 的词，如 author:Posner attention -memory。",
    ],
  ])(
    "says the search error of %j in English and in Chinese, whatever the engine's sentence",
    (text, english, chinese) => {
      const fault = {
        text,
        message: "The sentence of the engine.",
        hint: "Its hint.",
      };
      expect(inBothLocales(fault)).toEqual([english, chinese]);
    },
  );

  it.each([
    [
      "memory",
      "The Zotero database is locked.",
      "Close Zotero and search again.",
    ],
    [
      "...",
      'The search "..." has no word with a letter or a number, and no condition.',
      "Give a word, such as climate, or a condition, such as author:Posner, or omit the search.",
    ],
  ])(
    "says the message and the hint of the engine for another fault of %j",
    (text, message, hint) => {
      expect(faultText({ text, message, hint })).toBe(`${message} ${hint}`);
    },
  );
});
