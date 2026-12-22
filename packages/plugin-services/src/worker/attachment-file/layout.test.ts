import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  decodeHead,
  decodeInventory,
  decodeRanges,
  encodeHead,
  encodeInventory,
  encodeRange,
  entryName,
  parseEntryName,
  storeFolderPath,
  ZoteroKey,
} from "./layout.ts";
import { Md5 } from "./source.ts";

const md5 = Schema.decodeSync(Md5)("0123456789abcdef0123456789abcdef");
const key = Schema.decodeSync(ZoteroKey);
const attachmentKey = key("ABCD2345");
const itemKey = key("WXYZ6789");

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

describe("storeFolderPath", () => {
  it("nests a Mobile vault ID, which is a path, one folder per segment", () => {
    expect(storeFolderPath("/storage/emulated/0/Documents/Test")).toEqual([
      "zotlit",
      "storage",
      "emulated",
      "0",
      "Documents",
      "Test",
      "files",
    ]);
  });

  it("puts a desktop vault ID in one folder", () => {
    expect(storeFolderPath("0123456789abcdef")).toEqual([
      "zotlit",
      "0123456789abcdef",
      "files",
    ]);
  });

  it("refuses a vault ID that leaves the zotlit folder", () => {
    expect(() => storeFolderPath("/a/../b")).toThrow();
    expect(() => storeFolderPath("/")).toThrow();
  });
});

describe("entry names", () => {
  it("reads back each kind of entry it names", () => {
    for (const entry of [
      { kind: "data", md5 },
      { kind: "ranges", md5 },
      { kind: "head", md5 },
      { kind: "inventory" },
      { kind: "pendingInventory" },
      { kind: "buffer" },
      { kind: "backup" },
    ] as const)
      expect(parseEntryName(entryName(entry))).toEqual(entry);
  });

  it("ignores a name that is not one of the store's", () => {
    for (const name of [
      ".opaque",
      "ABCD2345",
      "abcd2345.owner",
      `${md5}.tmp`,
      `${md5.toUpperCase()}`,
      "WXYZ6789.kept.ranges",
      "WXYZ6789.kept",
    ])
      expect(parseEntryName(name)).toBeNull();
  });
});

describe("the presence log", () => {
  it("reads the ranges in the order they were appended", () => {
    const log = concat(
      encodeRange({ start: 65_536, end: 131_072 }),
      encodeRange({ start: 0, end: 10 }),
    );
    expect(decodeRanges(log)).toEqual([
      { start: 65_536, end: 131_072 },
      { start: 0, end: 10 },
    ]);
  });

  it("ignores a torn last record", () => {
    const whole = encodeRange({ start: 0, end: 10 });
    const torn = encodeRange({ start: 10, end: 20 }).subarray(0, 9);
    expect(decodeRanges(concat(whole, torn))).toEqual([{ start: 0, end: 10 }]);
  });

  it("ignores a record that is not a range of byte offsets", () => {
    const log = concat(
      encodeRange({ start: 10, end: 5 }),
      encodeRange({ start: 0.5, end: 4 }),
      encodeRange({ start: -1, end: 4 }),
      encodeRange({ start: 4, end: 8 }),
    );
    expect(decodeRanges(log)).toEqual([{ start: 4, end: 8 }]);
  });
});

describe("the head", () => {
  it("reads back the size and the time of the last open", () => {
    const head = { size: 209_715_200, openedAt: 1_765_400_000_123 };
    expect(decodeHead(encodeHead(head))).toEqual(head);
  });

  it("reads a torn head as absent", () => {
    const bytes = encodeHead({ size: 10, openedAt: 1 });
    expect(decodeHead(bytes.subarray(0, 12))).toBeNull();
    expect(decodeHead(new Uint8Array(0))).toBeNull();
  });
});

it("rejects an inventory with a changed key even when the key is valid", () => {
  const owners = new Map([
    [attachmentKey, { md5, itemKey, name: "A.pdf", newerInPart: null }],
  ]);
  const inventory = {
    owners,
    removing: null,
    kept: new Set([itemKey, `${itemKey}g118`]),
  };
  const bytes = encodeInventory(inventory);
  expect(decodeInventory(bytes)).toEqual(inventory);
  const key = new TextEncoder().encode(itemKey);
  const start = bytes.findIndex((_, i) =>
    key.every((byte, j) => bytes[i + j] === byte),
  );
  expect(start).toBeGreaterThan(0);
  bytes[start] = "A".charCodeAt(0);
  expect(decodeInventory(bytes)).toBeNull();
});

const newer = Schema.decodeSync(Md5)("b".repeat(32));

it.each([
  { title: "no text", name: "", newerInPart: null },
  {
    title: "an MD5 on its second line",
    name: `論文\n${newer}`,
    newerInPart: newer,
  },
  { title: "a line break at its end", name: "A.pdf\n", newerInPart: newer },
])("reads back an owner whose name has $title", ({ name, newerInPart }) => {
  const inventory = {
    owners: new Map([[attachmentKey, { md5, itemKey, name, newerInPart }]]),
    removing: null,
    kept: new Set([itemKey]),
  };
  expect(decodeInventory(encodeInventory(inventory))).toEqual(inventory);
});

it.each([
  { part: "digest", length: 16 },
  { part: "head", length: 34 },
  { part: "record", length: 60 },
])("rejects an inventory that ends in its $part", ({ length }) => {
  const bytes = encodeInventory({
    owners: new Map([
      [attachmentKey, { md5, itemKey, name: "A.pdf", newerInPart: null }],
    ]),
    removing: null,
    kept: new Set(),
  });
  expect(decodeInventory(bytes.subarray(0, length))).toBeNull();
});
