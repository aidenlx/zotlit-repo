import { describe, expect, it } from "vitest";

import type { AnnotViewAttachment } from "@zotlit/db";

import type { FollowMenuAction, FollowMenuEntry } from "./presentation.ts";
import {
  annotViewBody,
  closesTextEditor,
  followModeMenu,
} from "./presentation.ts";
import { initialAnnotState } from "./state.ts";
import type { AnnotState } from "./store.ts";

const ATTACHMENTS: AnnotViewAttachment[] = [
  {
    itemID: 1,
    indexedKey: "ATCH0001",
    path: "storage:first.pdf",
    annotCount: 2,
  },
  {
    itemID: 2,
    indexedKey: "ATCH0002",
    path: "storage:second.pdf",
    annotCount: 3,
  },
];

function state(overrides: Partial<AnnotState> = {}): AnnotState {
  return {
    ...initialAnnotState(),
    itemKey: "ABCD2345",
    pinnable: "ABCD2345",
    attachments: ATTACHMENTS,
    selectedAttachmentKey: "ATCH0001",
    annotations: [],
    sources: new Map([
      [
        "ATCH0001",
        {
          source: {
            kind: "zotero-db",
            database: { userID: null, localUserKey: null, serverID: null },
            libraryID: 1,
            libraryRevision: null,
          },
          scope: null,
        },
      ],
    ]),
    liveUpdatesOn: true,
    ...overrides,
  };
}

function entryActions(entries: FollowMenuEntry[]): FollowMenuAction[] {
  return entries.map((entry) => entry.action);
}

describe("the Follow Mode menu", () => {
  it("swaps Pin current item for Unpin while pinned", () => {
    expect(
      entryActions(followModeMenu(state({ followMode: "pinned" }))),
    ).toStrictEqual(["active-tab", "zotero-reader", "unpin", "choose-item"]);
  });

  it("leaves out the pin while no Item stands to be pinned", () => {
    const standalone = state({ itemKey: null, pinnable: null });

    expect(entryActions(followModeMenu(standalone))).toStrictEqual([
      "active-tab",
      "zotero-reader",
      "choose-item",
    ]);
  });
});

describe("what stands where the card list would", () => {
  it("lists once an Attachment and its Annotations are read", () => {
    expect(annotViewBody(state())).toEqual({ kind: "list" });
  });

  it("waits while the Attachment stands but its Annotations have not arrived", () => {
    expect(annotViewBody(state({ annotations: null }))).toEqual({
      kind: "loading",
    });
  });
});
it.each([
  { editing: true, started: false, target: "elsewhere", closes: true },
  { editing: true, started: true, target: "elsewhere", closes: false },
  { editing: true, started: false, target: "field", closes: false },
  { editing: true, started: false, target: "background", closes: false },
  { editing: false, started: false, target: "elsewhere", closes: false },
] as const)(
  "closes an editor for a completed press ($editing, $started, $target)",
  ({ editing, started, target, closes }) => {
    expect(closesTextEditor(editing, started, target)).toBe(closes);
  },
);
