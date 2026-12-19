import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  decodeHead,
  decodeInventory,
  encodeHead,
  encodeInventory,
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
      { kind: "legacy", md5, name: md5 },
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
    statuses: new Map(),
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

it("keeps names separate from pending versions and rejects every truncated inventory", () => {
  const newer = Schema.decodeSync(Md5)("b".repeat(32));
  for (const name of ["", `論文\n${newer}`, "A.pdf\n", "A.pdf"])
    for (const newerInPart of [null, newer]) {
      const owners = new Map([
        [attachmentKey, { md5, itemKey, name, newerInPart }],
      ]);
      const inventory = {
        owners,
        statuses: new Map(),
        removing: null,
        kept: new Set([itemKey, `${itemKey}g118`]),
      };
      const bytes = encodeInventory(inventory);
      expect(decodeInventory(bytes)).toEqual(inventory);
      for (let cut = 0; cut < bytes.length; cut++)
        expect(decodeInventory(bytes.subarray(0, cut))).toBeNull();
    }
});
