import { describe, expect, it } from "vitest";

import { pinItem, setFollowMode, unpin } from "./model.ts";
import type { AnnotViewState } from "./view-state.ts";

const ACTIVE_TAB: AnnotViewState = {
  followMode: "active-tab",
  previousMode: "active-tab",
  pinnedItemKey: null,
};

const READER: AnnotViewState = { ...ACTIVE_TAB, followMode: "zotero-reader" };

describe("Follow Mode transitions", () => {
  it("switches the source and forgets a pin it ends", () => {
    const pinned = pinItem("ITEMAAAA")(READER);

    expect(setFollowMode("active-tab")(pinned)).toEqual(ACTIVE_TAB);
  });

  it("pins an Item and remembers the mode the pin interrupts", () => {
    expect(pinItem("ITEMAAAA")(READER)).toEqual({
      followMode: "pinned",
      previousMode: "zotero-reader",
      pinnedItemKey: "ITEMAAAA",
    });
  });

  it("returns Unpin to the mode the pin interrupted", () => {
    expect(unpin(pinItem("ITEMAAAA")(READER))).toEqual(READER);
  });
});
