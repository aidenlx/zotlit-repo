// Copyright 2018-2024 the Deno authors. All rights reserved. MIT license.
import { describe, expect, it } from "vitest";

import type { ParseOptions } from "./ini-map.ts";
import { IniMap } from "./ini-map.ts";
import { parse } from "./parse.ts";

function expectValidParse(
  text: string,
  expected: unknown,
  options?: ParseOptions,
) {
  expect(parse(text, options)).toEqual(expected);
}

function expectInvalidParse(
  text: string,
  ErrorClass: new (...args: never[]) => Error,
  msgIncludes: string,
) {
  expect(() => parse(text)).toThrow(ErrorClass);
  expect(() => parse(text)).toThrow(msgIncludes);
}

describe("parse()", () => {
  it("parses keys and sections", () => {
    expectValidParse(
      `a=100`,
      { a: 100 },
      {
        reviver: (_, value) => Number(value),
      },
    );
    expectValidParse(`a=b\n[section]\nc=d`, { a: "b", section: { c: "d" } });
  });

  it("skips comments", () => {
    expectValidParse(`#comment\na=b`, { a: "b" });
    expectValidParse(`;comment\ra=b`, { a: "b" });
    expectValidParse(`//comment\n\ra=b`, { a: "b" });
  });

  it("keeps special characters", () => {
    expectValidParse(`a=👪`, { a: "👪" });
    expectValidParse(`a=🦕`, { a: "🦕" });
    expectValidParse(`a=\u543e\u8f29\u306f\u732b\u3067\u3042\u308b\u3002`, {
      a: "\u543e\u8f29\u306f\u732b\u3067\u3042\u308b\u3002",
    });
  });

  it("throws errors with correct messages", () => {
    expectInvalidParse(
      `:::::`,
      SyntaxError,
      "Unexpected token : in INI at line 1",
    );
    expectInvalidParse(
      `[`,
      SyntaxError,
      "Unexpected end of INI section at line 1",
    );
    expectInvalidParse(
      `[]`,
      SyntaxError,
      "Unexpected empty section name at line 1",
    );
    expectInvalidParse(
      `=100`,
      SyntaxError,
      "Unexpected empty key name at line 1",
    );
  });

  it("handles __proto__", () => {
    const json: unknown = JSON.parse('{"__proto__": 100}');
    const ini = parse("__proto__ = 100", {
      reviver: (key, value) => {
        if (key === "__proto__") return Number(value);
      },
    });
    expect(ini).toEqual(json);
    expect((ini as Record<string, number>).__proto__).toBe(100);
    expect((ini as Record<string, string>).__proto__).toBe(
      (json as Record<string, string>).__proto__,
    );
    expect(Object.getPrototypeOf(ini)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(ini)).toBe(Object.getPrototypeOf(json));
  });

  it("keeps the last of duplicate keys", () => {
    const json: unknown = JSON.parse('{"aaa": 0, "aaa": 1}');
    const ini = parse("aaa=0\naaa=1", {
      reviver: (_, value) => Number(value),
    });
    expect(ini).toEqual({ aaa: 1 });
    expect(ini).toEqual(json);
    expect(
      IniMap.from("#comment\naaa=0\naaa=1", { deduplicate: true }).toString(),
    ).toBe("#comment\naaa=1");
  });

  it("does not parse other than strings", () => {
    expectInvalidParse(
      undefined as never,
      SyntaxError,
      "Unexpected token undefined in INI at line 0",
    );
    expectInvalidParse(
      0 as never,
      SyntaxError,
      "Unexpected token 0 in INI at line 0",
    );
  });

  it("sets object properties with Object.defineProperty, so a __proto__ key cannot pollute the prototype (CVE-2022-46175)", () => {
    const original = Object.getOwnPropertyDescriptor(
      Object.prototype,
      "__proto__",
    )!;
    Object.defineProperty(Object.prototype, "__proto__", {
      ...original,
      set() {
        throw new Error(
          "Don't try to set the value directly to the key __proto__.",
        );
      },
    });
    try {
      expect(() => parse("[__proto__]\nisAdmin = true")).not.toThrow();
    } finally {
      Object.defineProperty(Object.prototype, "__proto__", original);
    }
  });
});
