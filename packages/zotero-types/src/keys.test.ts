import { describe, expect, it } from "vitest";

import {
  formatIndexedKey,
  INDEXED_KEY_RE,
  isIndexedKey,
  isItemKey,
  parseIndexedKey,
} from "./keys.ts";

describe("isItemKey", () => {
  it("accepts valid bare item keys", () => {
    expect(isItemKey("ABCD2345")).toBe(true);
  });

  it.each(["ABC123", "abcd2345", "ABCD01O5", "ABCD2345g42"])(
    "rejects %s",
    (key) => {
      expect(isItemKey(key)).toBe(false);
    },
  );
});

describe("formatIndexedKey", () => {
  it("returns the bare key for personal-library items", () => {
    expect(formatIndexedKey("ABCD2345", null)).toBe("ABCD2345");
    expect(formatIndexedKey("ABCD2345", undefined)).toBe("ABCD2345");
  });

  it("appends the group suffix for group-library items", () => {
    expect(formatIndexedKey("ABCD2345", 42)).toBe("ABCD2345g42");
  });
});

describe("parseIndexedKey", () => {
  it("returns a null groupID for a personal-library key", () => {
    expect(parseIndexedKey("ABCD2345")).toEqual({
      key: "ABCD2345",
      groupID: null,
    });
  });

  it("extracts the group id from a group key", () => {
    expect(parseIndexedKey("ABCD2345g42")).toEqual({
      key: "ABCD2345",
      groupID: 42,
    });
  });

  it("returns null for a malformed key", () => {
    expect(parseIndexedKey("not-a-key")).toBeNull();
  });

  it.each(["ABCD2345g", "ABCD2345gfoo", "ABCD2345g42g1"])(
    "returns null for an invalid group suffix %s",
    (key) => {
      expect(parseIndexedKey(key)).toBeNull();
    },
  );
});

describe("isIndexedKey", () => {
  it("accepts bare and group-suffixed keys", () => {
    expect(isIndexedKey("ABCD2345")).toBe(true);
    expect(isIndexedKey("ABCD2345g42")).toBe(true);
  });

  it("rejects malformed values", () => {
    expect(isIndexedKey("lowercase")).toBe(false);
    expect(isIndexedKey("ABCD2345g")).toBe(false);
  });
});

describe("the Indexed Key grammar", () => {
  const read = (key: string) => [
    INDEXED_KEY_RE.test(key),
    isIndexedKey(key),
    parseIndexedKey(key) !== null,
  ];

  it.each([
    "ABCD2345",
    "ZZZZZZZZ",
    "22222222",
    "ABCD2345g0",
    "ABCD2345g17",
    "ABCD2345g007",
    "ABCD2345g5749126",
    "ABCD2345g999999999999999",
  ])("reads %j in the pattern, the guard and the parser", (key) => {
    expect(read(key)).toEqual([true, true, true]);
  });

  it.each([
    "",
    "ABCD234",
    "ABCD23456",
    "abcd2345",
    "ABCD2340",
    "ABCD2341",
    "ABCDO345",
    " ABCD2345",
    "ABCD2345\n",
    "ABCD2345g",
    "ABCD2345G17",
    "ABCD2345g-1",
    "ABCD2345g1.5",
    "ABCD2345g1e3",
    "ABCD2345g17 ",
    "ABCD2345g17\n",
    "ABCD2345g17g1",
    "ABCD2345g٣",
    "g17",
    "ABCD2345g9007199254740993",
  ])("refuses %j in the pattern, the guard and the parser", (key) => {
    expect(read(key)).toEqual([false, false, false]);
  });
});
