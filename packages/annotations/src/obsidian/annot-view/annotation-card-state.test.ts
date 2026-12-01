import type {
  CardControl,
  CardControls,
} from "#obsidian/annot-view/card-controls.ts";
import type {
  AnnotationRecord,
  TextFieldDraft,
} from "#obsidian/annotation-repository/service.ts";
import { expect, it } from "vitest";

import {
  cardOffer,
  fieldDraftPanelState,
  fieldSurface,
} from "./annotation-card-state.ts";

const control: CardControl = {
  disabled: false,
  blocked: null,
  tooltip: "Edit",
};
const controls: CardControls = {
  color: control,
  comment: control,
  tags: control,
  text: control,
  delete: control,
};
const annotation: AnnotationRecord = {
  key: "AAAA1111",
  parentKey: "PDF00001",
  type: "highlight",
  color: "#ffd400",
  comment: "Saved comment",
  text: "Saved text",
  pageLabel: "1",
  sortIndex: "00000|000000|00000",
  tags: [],
  version: 1,
  lock: null,
  position: { kind: "pdf-rects", pageIndex: 0, rects: [[0, 0, 10, 10]] },
};
const draft = (text: string): TextFieldDraft => ({
  annotationKey: annotation.key,
  attachmentKey: annotation.parentKey,
  serverID: "fixture",
  baseline: "Saved",
  text,
  state: { kind: "conflict", fresh: "From Zotero" },
});
const now = Temporal.Instant.from("2026-01-01T00:00:00Z");

it("offers text fields only on the card selected alone", () => {
  expect(cardOffer(controls, true)).toBe(controls);
  expect(cardOffer(controls, false)).toEqual({
    ...controls,
    comment: null,
    text: null,
  });
});

it("keeps comment and Quoted Text conflicts in their own card surfaces", () => {
  const panel = (field: "comment" | "text") =>
    fieldDraftPanelState({
      annotation,
      field,
      draft: draft(`My ${field}`),
      capability: { kind: "writable" },
      now,
    });

  expect(panel("comment")).toMatchObject({
    kind: "conflict",
    conflict: { write: "comment", attempted: "My comment" },
  });
  expect(fieldSurface("comment")).toBe("card");
  expect(panel("text")).toMatchObject({
    kind: "conflict",
    conflict: { write: "text", attempted: "My text" },
  });
  expect(fieldSurface("text")).toBe("excerpt");
});

it("keeps a held Quoted Text draft in the Excerpt surface", () => {
  expect(
    fieldDraftPanelState({
      annotation,
      field: "text",
      draft: {
        ...draft("Corrected text"),
        manualSave: true,
        state: { kind: "editing" },
      },
      capability: { kind: "writable" },
      now,
    }),
  ).toMatchObject({ kind: "held", held: { text: "Corrected text" } });
  expect(fieldSurface("text")).toBe("excerpt");
});
