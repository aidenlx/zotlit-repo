import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import { expect, it } from "vitest";

import type { SelectedText } from "@zotlit/pdf-structure";

import {
  planCover,
  planFieldScroll,
  planPopup,
  popupContentKey,
  popupVariantOf,
} from "./mark-popup-plan.ts";
import type { Transition } from "./reader-surface-state.ts";
import {
  adjustSelection,
  captureSelection,
  ingestRecords,
  initialReaderSurfaceState,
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

it("wants a popup for a selected mark and for a new highlight, and none for a selection still adjusted", () => {
  expect(popupVariantOf(after())).toBeNull();
  expect(popupVariantOf(after(selectMark("WORD2222")))).toBe("selected");
  expect(popupVariantOf(after(selectMark("WORD2222", { quiet: true })))).toBe(
    null,
  );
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
  const covered = planCover(false, { covered: true, refresh: true });
  expect(covered.refresh).toBe(false);

  const scrolled = planCover(covered.waits, { covered: true, refresh: false });
  const back = planCover(scrolled.waits, { covered: false, refresh: false });
  expect(back.refresh).toBe(true);
  expect(
    planCover(back.waits, { covered: false, refresh: false }).refresh,
  ).toBe(false);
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
  const first = popupContentKey(after(capture()));
  expect(
    popupContentKey(after(capture(), setCommenting(true), typeComment("a"))),
  ).toBe(first);
  expect(popupContentKey(after(capture("NEWMARK3")))).not.toBe(first);
  expect(popupContentKey(after(selectMark("WORD2222")))).not.toBe(first);
});

it("scrolls one time to the text of an open field, once the pages end above the keyboard", () => {
  const commenting = after(selectMark("WORD2222"), setCommenting(true));
  const view = {
    isOpen: true,
    keyboard: 263,
    pagesBottom: () => 537,
    scrolledFor: null,
    viewHeight: 800,
  };

  expect(
    planFieldScroll(commenting, { ...view, pagesBottom: () => 800 }),
  ).toEqual({ scrolls: false, scrolledFor: null });
  const { scrolls, scrolledFor } = planFieldScroll(commenting, view);
  expect(scrolls).toBe(true);
  expect(planFieldScroll(commenting, { ...view, scrolledFor })).toEqual({
    scrolls: false,
    scrolledFor,
  });
  expect(
    planFieldScroll(after(selectMark("WORD2222"), setTagging(true)), {
      ...view,
      scrolledFor,
    }).scrolls,
  ).toBe(true);
  expect(
    planFieldScroll(commenting, { ...view, keyboard: 0, scrolledFor }),
  ).toEqual({ scrolls: false, scrolledFor: null });
});
