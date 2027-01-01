// @vitest-environment happy-dom
import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { HoverParent } from "obsidian";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { SelectedText } from "@zotlit/pdf-structure";

import type { Point } from "./hit-test.ts";
import { MarkPopupHost } from "./mark-popup-host.ts";
import { update } from "./reader-surface-model.ts";
import {
  adjustSelection,
  captureSelection,
  ingestAnnotationState,
  ingestRecords,
  selectMark,
  setCommenting,
  typeComment,
} from "./reader-surface-state.ts";

import {
  annotation,
  readerSurface,
  toolColors,
} from "#__fixtures__/pdf-annotation-editor.ts";

const NOW = Temporal.Instant.from("2026-09-17T10:00:00Z");

const WORD = annotation("WORD2222", "highlight", {
  pageIndex: 0,
  rects: [[200, 610, 240, 630]],
});
const LINE = annotation("LINE3333", "highlight", {
  pageIndex: 0,
  rects: [[100, 600, 500, 640]],
});
const CAPTURED: SelectedText = {
  pageIndex: 0,
  rects: [[58.054, 601.98, 211.489, 610.112]],
  text: "this process",
};

function variant(label: string, at: Point | null) {
  let anchor = at;
  const renders: HTMLElement[] = [];
  return {
    renders,
    unanchored: vi.fn(),
    moveTo(next: Point | null) {
      anchor = next;
    },
    anchor: () => anchor,
    text: () => anchor && { top: anchor.y - 5, bottom: anchor.y },
    render: (content: HTMLElement) => {
      renders.push(content);
      return createElement("span", null, label);
    },
  };
}

function host() {
  const surface = readerSurface({
    colors: toolColors().current(),
    capability: { kind: "writable" },
    now: NOW,
  });
  update(surface, ingestRecords([WORD, LINE]));
  const parent: HoverParent = { hoverPopover: null };
  const selected = variant("selected row", { x: 220, y: 182 });
  const create = variant("create row", { x: 100, y: 300 });
  let shown = true;
  const pages = document.body.createDiv();
  const reader = { barHeight: 0 };
  const reads = { shown: 0 };
  const popupHost = new MarkPopupHost({
    parent,
    doc: () => document,
    viewEl: document.body,
    pagesEl: () => pages,
    scrollBy: (pixels) => {
      pages.scrollTop += pixels;
    },
    paperInView: () => {
      const { top, bottom } = pages.getBoundingClientRect();
      return { top, bottom: bottom - reader.barHeight };
    },
    surface,
    shown: () => {
      reads.shown++;
      return shown;
    },
    variants: { selected, create },
  });
  return {
    surface,
    selected,
    create,
    pages,
    reader,
    host: popupHost,
    reads,
    cover(covered: boolean) {
      shown = !covered;
    },
    popup: () => parent.hoverPopover,
    [Symbol.dispose]() {
      popupHost[Symbol.dispose]();
    },
  };
}

const KEY = "NEWMARK2" as NewAnnotationKey;
const KEYBOARD_HEIGHT = "--keyboard-height";

afterEach(() => {
  document.body.empty();
  document.documentElement.style.removeProperty(KEYBOARD_HEIGHT);
});

it("reads no layout on a scroll while nothing floats", () => {
  using h = host();
  const before = h.reads.shown;

  h.host.sync();
  h.host.sync();

  expect(h.reads.shown).toBe(before);
});

it("shows what floats now once the PDF is back, after a change made while another tab covered it", () => {
  using h = host();
  update(
    h.surface,
    captureSelection({
      key: KEY,
      captured: CAPTURED,
      anchorAt: { pageIndex: 0, fx: 0.5, fy: 0.5 },
    }),
  );

  h.cover(true);
  h.host.sync();
  update(h.surface, selectMark("WORD2222"));

  h.cover(false);
  h.host.sync();
  expect(h.selected.renders).toHaveLength(1);
  expect(h.popup()?.staticPos).toEqual({ x: 220, y: 182 });
});

it("tells the create variant its anchor left the screen, so it can drop its selection", () => {
  using h = host();
  update(
    h.surface,
    captureSelection({
      key: KEY,
      captured: CAPTURED,
      anchorAt: { pageIndex: 0, fx: 0.5, fy: 0.5 },
    }),
  );
  expect(h.popup()).not.toBeNull();

  h.create.moveTo(null);
  h.host.sync();

  expect(h.popup()).toBeNull();
  expect(h.create.unanchored).toHaveBeenCalledOnce();
  expect(h.selected.unanchored).not.toHaveBeenCalled();
});

it("keeps the comment editor while the keyboard of a phone covers its mark, also when the annotation changes", () => {
  using h = host();
  update(h.surface, selectMark("WORD2222"));
  update(h.surface, setCommenting(true));
  const editor = h.popup();

  document.documentElement.style.setProperty(KEYBOARD_HEIGHT, "263px");
  h.selected.moveTo(null);
  h.host.sync();
  expect(h.popup()).toBe(editor);

  update(h.surface, ingestRecords([{ ...WORD, comment: "saved" }, LINE]));
  update(
    h.surface,
    ingestAnnotationState("WORD2222", {
      mutation: { kind: "idle" },
      unsent: {
        kind: "waiting",
        since: null,
        onlyCopy: false,
        mayHaveArrived: false,
      },
      textDrafts: { comment: null, text: null },
      tagDraft: null,
      hidden: false,
      gone: false,
    }),
  );
  expect(h.popup()).toBe(editor);

  document.documentElement.style.setProperty(KEYBOARD_HEIGHT, "0px");
  h.host.sync();
  expect(h.popup()).toBeNull();
});

it("scrolls the pages once for an open field, to the marked text above the keyboard and the bar of the reader, and then leaves them to the user", async () => {
  using h = host();
  const keyboardTop = window.innerHeight - 263;
  h.reader.barHeight = 45;
  const underBar = keyboardTop - 5;
  const top = 100;
  const pagesBox = vi.spyOn(h.pages, "getBoundingClientRect");
  const pagesEnd = (y: number) =>
    pagesBox.mockReturnValue(new DOMRect(0, top, 400, y - top));
  pagesEnd(window.innerHeight);
  const inPages = vi.spyOn(h.selected, "text");
  inPages.mockImplementation(() => {
    const y = underBar - h.pages.scrollTop;
    return { top: y - 5, bottom: y };
  });
  update(h.surface, selectMark("WORD2222"));
  update(h.surface, setCommenting(true));
  expect(h.pages.scrollTop).toBe(0);
  const editor = h.popup();

  pagesEnd(keyboardTop);
  document.documentElement.style.setProperty(KEYBOARD_HEIGHT, "263px");
  await vi.waitFor(() => expect(h.pages.scrollTop).toBeGreaterThan(0));

  const text = h.selected.text()!;
  expect(text.top).toBeGreaterThanOrEqual(top);
  expect(text.bottom).toBeLessThanOrEqual(keyboardTop - h.reader.barHeight);
  expect(h.popup()).toBe(editor);

  h.pages.scrollTop = 7;
  update(h.surface, ingestRecords([{ ...WORD, comment: "typed" }, LINE]));
  expect(h.selected.renders.length).toBeGreaterThan(2);
  expect(h.pages.scrollTop).toBe(7);
});

it("brings the open comment field into view at each step of the keyboard, which leaves the popup less room", async () => {
  using h = host();
  const pagesBox = vi.spyOn(h.pages, "getBoundingClientRect");
  update(h.surface, selectMark("WORD2222"));
  update(h.surface, setCommenting(true));
  const field = h.popup()!.hoverEl.createEl("input");
  field.focus();
  const intoView = vi.spyOn(field, "scrollIntoView");

  for (const keyboard of [48, 263]) {
    intoView.mockClear();
    pagesBox.mockReturnValue(
      new DOMRect(0, 100, 400, window.innerHeight - keyboard - 100),
    );
    document.documentElement.style.setProperty(
      KEYBOARD_HEIGHT,
      `${keyboard}px`,
    );
    await vi.waitFor(() => expect(intoView).toHaveBeenCalled());
  }
});

it("gives the next new highlight empty fields in the popup that stays open", async () => {
  using h = host();
  vi.spyOn(h.create, "render").mockImplementation(() => createElement("input"));
  const captureAs = (key: string) =>
    update(
      h.surface,
      captureSelection({
        key: key as NewAnnotationKey,
        captured: CAPTURED,
        anchorAt: { pageIndex: 0, fx: 0.5, fy: 0.5 },
      }),
    );
  const field = () => h.popup()!.hoverEl.querySelector("input")!;
  captureAs("NEWMARK2");
  await vi.waitFor(() => expect(field()).not.toBeNull());
  field().value = "about the first";

  captureAs("NEWMARK3");

  await vi.waitFor(() => expect(field().value).toBe(""));
});

it("closes the popup of a new highlight with no comment when the keyboard covers its text", () => {
  using h = host();
  update(
    h.surface,
    captureSelection({
      key: KEY,
      captured: CAPTURED,
      anchorAt: { pageIndex: 0, fx: 0.5, fy: 0.5 },
    }),
  );
  expect(h.popup()).not.toBeNull();

  document.documentElement.style.setProperty(KEYBOARD_HEIGHT, "263px");
  h.create.moveTo(null);
  h.host.sync();

  expect(h.popup()).toBeNull();
});

it("keeps the popup of a new highlight while the keyboard closes after its comment field", () => {
  using h = host();
  update(
    h.surface,
    captureSelection({
      key: KEY,
      captured: CAPTURED,
      anchorAt: { pageIndex: 0, fx: 0.5, fy: 0.5 },
    }),
  );
  update(h.surface, setCommenting(true));
  update(h.surface, typeComment("worth quoting"));
  const popup = h.popup();
  document.documentElement.style.setProperty(KEYBOARD_HEIGHT, "263px");
  h.create.moveTo(null);

  update(h.surface, setCommenting(false));
  expect(h.popup()).toBe(popup);
  expect(h.create.unanchored).not.toHaveBeenCalled();

  document.documentElement.style.setProperty(KEYBOARD_HEIGHT, "0px");
  h.host.sync();
  expect(h.popup()).toBeNull();
});

it("hides the popup of a new highlight while its selection is adjusted with the keyboard open, and shows it after", () => {
  using h = host();
  const draft = {
    key: KEY,
    captured: CAPTURED,
    anchorAt: { pageIndex: 0, fx: 0.5, fy: 0.5 },
  };
  update(h.surface, captureSelection(draft));
  update(h.surface, setCommenting(true));
  update(h.surface, typeComment("worth quoting"));
  document.documentElement.style.setProperty(KEYBOARD_HEIGHT, "263px");

  update(h.surface, adjustSelection(KEY));
  h.host.sync();
  expect(h.popup()).toBeNull();
  expect(h.create.unanchored).not.toHaveBeenCalled();

  update(h.surface, captureSelection(draft));
  expect(h.popup()).not.toBeNull();
});
