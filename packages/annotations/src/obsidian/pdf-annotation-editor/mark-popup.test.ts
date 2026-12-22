import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { MutationState } from "#obsidian/annotation-repository/write.ts";
import { describe, expect, it } from "vitest";

import type { MarkPopupRow } from "./mark-popup.tsx";
import { markPopupRow } from "./mark-popup.tsx";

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

function row(
  overrides: {
    annotation?: AnnotationRecord;
    capability?: EditingCapability;
    mutation?: MutationState;
    stack?: { index: number; total: number };
    tagging?: boolean;
  } = {},
): MarkPopupRow {
  return markPopupRow({
    annotation: overrides.annotation ?? HIGHLIGHT,
    blocks: capabilityBlocks(overrides.capability ?? { kind: "writable" }, NOW),
    mutation: overrides.mutation ?? IDLE,
    stack: overrides.stack ?? { index: 0, total: 1 },
    tagging: overrides.tagging ?? false,
    now: NOW,
  });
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
});
