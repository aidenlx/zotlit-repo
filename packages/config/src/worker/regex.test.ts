import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dynamicRegExp, regex } from "./regex.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
const same = <A, B>(proof: Equal<A, B>) => proof;

const KEY = "[A-Z0-9]{8}";

describe("regex", () => {
  it("types the groups of a pattern with a const fragment", () => {
    const pattern = regex(`^(?<key>${KEY})-(\\d+)$`);
    const match = pattern.exec("ABCD1234-42");
    assert.ok(match);
    same<typeof match.groups.key, string>(true);
    same<(typeof match)[2], `${number}`>(true);
    assert.equal(match.groups.key, "ABCD1234");
    assert.equal(match[2], "42");
  });

  it("types the groups of a pattern with RegExp.escape(text) and flags", () => {
    const text: string = "a.b";
    const pattern = regex(`^(?<head>${RegExp.escape(text)})(x)?$`, "i");
    same<typeof pattern.flags, "i">(true);
    const match = pattern.exec("A.B");
    assert.ok(match);
    const head: string = match.groups.head;
    const second: string | undefined = match[2];
    assert.equal(head, "A.B");
    assert.equal(second, undefined);
    assert.equal(pattern.exec("aXb"), null);
  });

  it("rejects a pattern hole that is not a const fragment or escaped text", () => {
    const text: string = "a";
    const count: number = 1;
    const reject = () => {
      // @ts-expect-error a bare string hole
      regex(`^${text}$`);
      // @ts-expect-error a number hole
      regex(`^${count}$`);
      // @ts-expect-error a string that is not a literal
      regex(text);
      // @ts-expect-error String.raw widens the pattern to string
      regex(String.raw`^(\w+)$`);
      // @ts-expect-error an unbalanced group
      regex("(a");
      // @ts-expect-error a flag that RegExp does not know
      regex("a", "x");
    };
    assert.equal(typeof reject, "function");
  });

  it("rejects a group that the pattern does not have", () => {
    const match = regex("^(?<year>[0-9]{4})$").exec("2024");
    assert.ok(match);
    // @ts-expect-error the pattern has no group named month
    assert.equal(match.groups.month, undefined);
  });

  it("builds the RegExp that the pattern and flags give", () => {
    const pattern = regex("^(a)(?:b)$", "gi");
    assert.ok(pattern instanceof RegExp);
    assert.equal(pattern.source, "^(a)(?:b)$");
    assert.equal(pattern.flags, "gi");
  });
});

describe("regex.as", () => {
  it("types the groups that the call gives", () => {
    const pattern = regex.as<string, { captures: [string] }>("^(.+)$");
    const match = pattern.exec("text");
    assert.ok(match);
    same<(typeof match)[1], string>(true);
    assert.equal(match[1], "text");
  });
});

describe("dynamicRegExp", () => {
  it("builds a pattern from text and types the groups that the call gives", () => {
    const source: string = "^(?<word>\\w+)$";
    const pattern = dynamicRegExp<string, { names: { word: string } }>(
      "a pattern that the test gives as text",
      source,
      "u",
    );
    const match = pattern.exec("word");
    assert.ok(match);
    same<typeof match.groups.word, string>(true);
    assert.equal(match.groups.word, "word");
    assert.equal(pattern.flags, "u");
  });
});
