import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { MutationState } from "#obsidian/annotation-repository/write.ts";
import { describe, expect, it } from "vitest";

import type {
  MarkPopupOffers,
  MarkPopupRow,
  MarkPopupRowInput,
} from "./mark-popup.tsx";
import { markPopupRow, popupHolds } from "./mark-popup.tsx";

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
    const reason = "You do not have write access to this library.";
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
