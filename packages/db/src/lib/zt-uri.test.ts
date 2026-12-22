import { describe, expect, it } from "vitest";

import { itemUri, itemWebUrl } from "./zt-uri.ts";

describe("itemWebUrl", () => {
  it("uses the groups URL for a group item, also with no username", () => {
    expect(itemWebUrl("ABC12345", 42, null)).toBe(
      "https://www.zotero.org/groups/42/items/ABC12345",
    );
  });

  it("uses the slug of the username for a personal item", () => {
    expect(itemWebUrl("ABC12345", null, "Sample Reader@home!")).toBe(
      "https://www.zotero.org/sample_readerhome/items/ABC12345",
    );
  });

  it("returns null for a personal item with no username", () => {
    expect(itemWebUrl("ABC12345", null, null)).toBeNull();
  });
});

describe("itemUri", () => {
  const synced = { userID: 654321, localUserKey: "XmplKey8" };
  const local = { userID: null, localUserKey: "XmplKey8" };
  const unknown = { userID: null, localUserKey: null };

  it("uses the account id, or the local key for a never-synced account", () => {
    expect(itemUri("ABC12345", null, synced)).toBe(
      "http://zotero.org/users/654321/items/ABC12345",
    );
    expect(itemUri("ABC12345", null, local)).toBe(
      "http://zotero.org/users/local/XmplKey8/items/ABC12345",
    );
  });

  it("needs no account id for a group item, and returns null for a personal one", () => {
    expect(itemUri("ABC12345", 42, unknown)).toBe(
      "http://zotero.org/groups/42/items/ABC12345",
    );
    expect(itemUri("ABC12345", null, unknown)).toBeNull();
  });
});
