import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import { expect, it } from "vitest";

import type { SelectedText } from "@zotlit/pdf-structure";

import {
  holdRefreshWhileCovered,
  scrollOncePerField,
  planPopup,
  keyContentByMark,
  popupVariantOf,
} from "./mark-popup-plan.ts";
import type { Transition } from "./reader-surface-state.ts";
import {
  adjustSelection,
  beginAdjust,
  captureSelection,
  endAdjust,
  ingestRecords,
  initialReaderSurfaceState,
  moveAdjust,
  selectMark,
  setCommenting,
  setTagging,
  typeComment,
} from "./reader-surface-state.ts";

import { annotation, toolColors } from "#__fixtures__/pdf-annotation-editor.ts";

const WORD = annotation("WORD2222", "highlight", {
  pageIndex: 0,
  rects: [[200, 610, 240, 630]],
});
const CAPTURED: SelectedText = {
  pageIndex: 0,
  rects: [[58.054, 601.98, 211.489, 610.112]],
  text: "this process",
};
const KEY = "NEWMARK2" as NewAnnotationKey;
const ANCHOR = { x: 220, y: 182 };

const capture = (key: string = KEY) =>
  captureSelection({
    key: key as NewAnnotationKey,
    captured: CAPTURED,
    anchorAt: { pageIndex: 0, fx: 0.5, fy: 0.5 },
  });

const after = (...steps: readonly Transition[]) =>
  [ingestRecords([WORD]), ...steps].reduce(
    (state, step) => step(state),
    initialReaderSurfaceState({
      colors: toolColors().current(),
      capability: { kind: "writable" },
      now: Temporal.Instant.from("2026-09-17T10:00:00Z"),
    }),
  );

const OPEN = {
  anchor: null,
  isOpen: true,
  keyboardOpen: false,
  refresh: false,
};

it("wants a popup for a selected mark and for a new highlight, and none while the user still changes its range", () => {
  expect(popupVariantOf(after())).toBeNull();
  expect(popupVariantOf(after(selectMark("WORD2222")))).toBe("selected");
  expect(popupVariantOf(after(selectMark("WORD2222", { quiet: true })))).toBe(
    null,
  );
  const dragged = after(
    selectMark("WORD2222"),
    beginAdjust({ grip: "end", from: [240, 620] }),
    moveAdjust({
      kind: "pdf-rects",
      pageIndex: 0,
      rects: [[200, 610, 260, 630]],
    }),
  );
  expect(popupVariantOf(dragged)).toBeNull();
  expect(popupVariantOf(endAdjust(dragged)[1])).toBe("selected");
  expect(popupVariantOf(after(capture()))).toBe("create");
  expect(popupVariantOf(after(capture(), adjustSelection(KEY)))).toBeNull();
  expect(
    popupVariantOf(after(capture(), adjustSelection(KEY), capture())),
  ).toBe("create");
});

it("opens at the anchor, follows it, and hides once the anchor left the view", () => {
  const state = after(capture());
  const anchored = { ...OPEN, anchor: ANCHOR };

  expect(planPopup(state, { ...anchored, isOpen: false })).toEqual({
    kind: "open",
    anchor: ANCHOR,
  });
  expect(planPopup(state, { ...anchored, refresh: true })).toEqual({
    kind: "keep",
    refresh: true,
    anchor: ANCHOR,
  });
  expect(planPopup(state, OPEN)).toEqual({ kind: "hide" });
  expect(planPopup(state, { ...OPEN, isOpen: false })).toEqual({
    kind: "none",
  });
});

it("draws a change that came while another tab covered the PDF once, when the PDF is back", () => {
  const refreshes = holdRefreshWhileCovered();
  expect(refreshes({ covered: true, refresh: true })).toBe(false);
  expect(refreshes({ covered: true, refresh: false })).toBe(false);

  expect(refreshes({ covered: false, refresh: false })).toBe(true);
  expect(refreshes({ covered: false, refresh: false })).toBe(false);
});

it("keeps an open field while the keyboard of a phone covers its mark, and hides it once the keyboard closes", () => {
  const docked = { kind: "keep", refresh: false, anchor: "lower-edge" };
  const covered = { ...OPEN, keyboardOpen: true };
  for (const state of [
    after(selectMark("WORD2222"), setCommenting(true)),
    after(selectMark("WORD2222"), setTagging(true)),
    after(capture(), setCommenting(true)),
    after(
      capture(),
      setCommenting(true),
      typeComment("worth quoting"),
      setCommenting(false),
    ),
  ]) {
    expect(planPopup(state, covered)).toEqual(docked);
    expect(planPopup(state, OPEN)).toEqual({ kind: "hide" });
  }
});

it("hides a popup with no field when the keyboard covers its text", () => {
  const covered = { ...OPEN, keyboardOpen: true };
  expect(planPopup(after(capture()), covered)).toEqual({ kind: "hide" });
  expect(planPopup(after(selectMark("WORD2222")), covered)).toEqual({
    kind: "hide",
  });
});

it("hides the popup of a new highlight while its selection is adjusted, also with a comment typed", () => {
  const state = after(
    capture(),
    setCommenting(true),
    typeComment("worth quoting"),
    adjustSelection(KEY),
  );
  expect(planPopup(state, { ...OPEN, keyboardOpen: true })).toEqual({
    kind: "hide",
  });
});

it("starts the next new highlight with empty fields, and keeps the fields of the one that is typed in", () => {
  const keyOf = (...steps: readonly Transition[]) =>
    keyContentByMark(after(...steps), null).key;
  const first = keyOf(capture());
  expect(keyOf(capture(), setCommenting(true), typeComment("a"))).toBe(first);
  expect(keyOf(capture("NEWMARK3"))).not.toBe(first);
  expect(keyOf(selectMark("WORD2222"))).not.toBe(first);
});

it("scrolls one time to the text of an open field, once the pages end above the keyboard", () => {
  const commenting = after(selectMark("WORD2222"), setCommenting(true));
  const tagging = after(selectMark("WORD2222"), setTagging(true));
  const view = {
    isOpen: true,
    keyboard: 263,
    pagesBottom: () => 537,
    viewHeight: 800,
  };
  const scrolls = scrollOncePerField();

  expect(scrolls(commenting, { ...view, pagesBottom: () => 800 })).toBe(false);
  expect(scrolls(commenting, view)).toBe(true);
  expect(scrolls(commenting, view)).toBe(false);
  expect(scrolls(tagging, view)).toBe(true);

  expect(scrolls(tagging, { ...view, keyboard: 0 })).toBe(false);
  expect(scrolls(tagging, view)).toBe(true);
});
