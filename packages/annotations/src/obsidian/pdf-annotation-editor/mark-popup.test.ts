import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { MutationState } from "#obsidian/annotation-repository/write.ts";
import { describe, expect, it } from "vitest";

import type {
  MarkPopupOffers,
  MarkPopupRow,
  MarkPopupRowInput,
} from "./mark-popup.tsx";
import {
  markPopupRow,
  placeByMark,
  popupHolds,
  scrollToText,
} from "./mark-popup.tsx";

import { annotation } from "#__fixtures__/pdf-annotation-editor.ts";
import { capabilityBlocks } from "#obsidian/annot-view/card-controls.ts";
import { IDLE } from "#obsidian/annotation-repository/write.ts";

const NOW = Temporal.Instant.from("2026-09-17T10:00:00Z");

const HIGHLIGHT: AnnotationRecord = {
  ...annotation("PUPR5FG5", "highlight", {
    pageIndex: 0,
    rects: [[265.833, 611.202, 374.503, 620.019]],
  }),
  text: "a quoted sentence",
};

interface RowOverrides {
  annotation?: AnnotationRecord;
  capability?: EditingCapability;
  mutation?: MutationState;
  stack?: { index: number; total: number };
  tagging?: boolean;
  offers?: MarkPopupOffers;
}

function row(overrides: RowOverrides = {}): MarkPopupRow {
  return markPopupRow(rowInput(overrides));
}

function rowInput(overrides: RowOverrides): MarkPopupRowInput {
  return {
    annotation: overrides.annotation ?? HIGHLIGHT,
    blocks: capabilityBlocks(overrides.capability ?? { kind: "writable" }, NOW),
    mutation: overrides.mutation ?? IDLE,
    unsent: null,
    stack: overrides.stack ?? { index: 0, total: 1 },
    tagging: overrides.tagging ?? false,
    offers: overrides.offers ?? { edits: true, reveal: true },
    now: NOW,
  };
}

function verbs(
  built: MarkPopupRow,
): Partial<Record<string, [boolean, string]>> {
  return Object.fromEntries(
    built.verbs.map((verb) => [verb.id, [verb.disabled, verb.tooltip]]),
  );
}

describe("markPopupRow", () => {
  it("stands the writes down under a block, and says why in each", () => {
    const built = row({
      capability: { kind: "read-only", reason: "library-read-only" },
    });
    const reason =
      "Only some members of this group can edit its library. If you need to edit it, ask the owner of the group.";
    expect(verbs(built)).toEqual({
      color: [true, reason],
      tags: [true, reason],
      copy: [false, "Copy annotation text"],
      delete: [true, reason],
      reveal: [false, "Reveal in the annotation view"],
    });
    expect(built.comment).toMatchObject({
      disabled: false,
      blocked: { reason },
    });
  });

  it("shows no edit in a group that lets this user edit nothing", () => {
    const built = row({
      capability: { kind: "read-only", reason: "group-read-only" },
      offers: { edits: false, reveal: false },
    });

    expect(verbs(built)).toEqual({ copy: [false, "Copy annotation text"] });
    expect(built.comment).toBeNull();
  });
});

describe("popupHolds", () => {
  const phone = { edits: false, reveal: false };
  const bare = { ...HIGHLIGHT, text: null };

  it("opens no popup for a mark of the online library that has nothing to show", () => {
    expect(popupHolds(rowInput({ annotation: bare, offers: phone }))).toBe(
      false,
    );
  });

  it.each([
    ["text", { annotation: HIGHLIGHT }],
    ["a comment", { annotation: { ...bare, comment: "Check this" } }],
    ["a tag", { annotation: { ...bare, tags: ["method"] } }],
    ["a mark under it", { annotation: bare, stack: { index: 0, total: 2 } }],
  ])("opens the popup for a mark with %s", (_what, overrides) => {
    expect(popupHolds(rowInput({ ...overrides, offers: phone }))).toBe(true);
  });
});

describe("placeByMark", () => {
  const free = { top: 76, bottom: 538 };

  it.each([
    ["low", 553, "above"],
    ["in the middle", 389, "above"],
    ["high", 221, "below"],
    ["under the title bar", 40, "below"],
  ])("keeps the popup of a %s mark in the free room", (_what, y, side) => {
    const place = placeByMark(y, 300, free);
    const top = side === "above" ? place.edge - place.room : place.edge;
    expect(place.side).toBe(side);
    expect(top).toBeGreaterThanOrEqual(free.top);
    expect(top + place.room).toBeLessThanOrEqual(free.bottom);
  });

  describe("on a phone on its side, with little room on each side of the mark", () => {
    const low = { top: 80, bottom: 254 };

    it("gives a popup that would be cut the whole free area", () => {
      expect(placeByMark(168, 339, low).room).toBe(low.bottom - low.top);
    });

    it("keeps a popup that fits clear of its mark", () => {
      expect(placeByMark(168, 45, low).edge).toBeLessThan(168);
    });
  });
});

describe("scrollToText", () => {
  const upright = { top: 200, bottom: 430 };
  const under = { top: 323, bottom: 430 };

  it.each([
    {
      what: "in sight above its popup",
      text: { top: 298, bottom: 303 },
      popup: under,
      pages: upright,
    },
    {
      what: "in sight under its popup",
      text: { top: 384, bottom: 388 },
      popup: { top: 261, bottom: 368 },
      pages: upright,
    },
  ])("leaves the pages for a text $what", ({ text, popup, pages }) => {
    expect(scrollToText(text, { popup, pages })).toBe(0);
  });

  it.each([
    ["behind the keyboard", { top: 549, bottom: 553 }],
    ["behind its popup", { top: 350, bottom: 354 }],
    ["above the pages", { top: 20, bottom: 24 }],
    ["cut by the keyboard", { top: 420, bottom: 445 }],
  ])("brings the whole text to the top from %s", (_what, text) => {
    const distance = scrollToText(text, { popup: under, pages: upright });
    expect(text.top - distance).toBeGreaterThanOrEqual(upright.top);
    expect(text.bottom - distance).toBeLessThan(upright.top + 60);
  });

  it("brings the text to the bottom of the pages of a phone on its side, where the popup fits only above it", () => {
    const text = { top: 271, bottom: 280 };
    const distance = scrollToText(text, {
      popup: { top: 102, bottom: 209 },
      pages: { top: 143, bottom: 209 },
    });
    expect(text.bottom - distance).toBe(209);
  });

  it("shows the last lines of a text as tall as the pages, with room for the popup", () => {
    const text = { top: 300, bottom: 600 };
    const bottom =
      text.bottom - scrollToText(text, { popup: under, pages: upright });
    expect(bottom).toBeGreaterThan(upright.top + 80);
    expect(bottom).toBeLessThanOrEqual(upright.bottom - 80);
  });
});
