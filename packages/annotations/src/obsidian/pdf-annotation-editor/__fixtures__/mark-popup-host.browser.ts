import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { Transition } from "#obsidian/pdf-annotation-editor/reader-surface-state.ts";
import type { HoverParent } from "obsidian";
import { createElement } from "react";

import { parseAnnotationPosition } from "@zotlit/db";
import { makeAtomRegistry } from "@zotlit/plugin-kernel/atom-registry.ts";
import { windowOf } from "@zotlit/ui/window-of.ts";

import { MarkPopupHost } from "#obsidian/pdf-annotation-editor/mark-popup-host.ts";
import {
  makeReaderSurfaceModel,
  update,
} from "#obsidian/pdf-annotation-editor/reader-surface-model.ts";
import {
  captureSelection,
  ingestRecords,
  initialReaderSurfaceState,
  selectMark,
  setCommenting,
} from "#obsidian/pdf-annotation-editor/reader-surface-state.ts";
import { resolveToolColors } from "#obsidian/pdf-annotation-editor/tools.ts";

export interface MarkPopupHostReport {
  readonly looksAtIdleScroll: number;
  readonly drawnForTheOtherTab: {
    readonly covered: number;
    readonly back: number;
    readonly movedBy: number;
  };
  readonly opensOverTheOtherTab: boolean;
  readonly leftTheView: {
    readonly told: readonly { readonly wasOpen: boolean }[];
    readonly open: boolean;
  };
  readonly nextHighlight: { readonly typed: string; readonly next: string };
  readonly keyboard: {
    readonly barAloneCoversMarkBefore: boolean;
    readonly markIsAboveBarAfter: boolean;
    readonly scrollOfTheUserStays: boolean;
    readonly keepsTheOpenField: boolean;
    readonly drawsAChangeAtTheLowerEdge: boolean;
    readonly openAfterItCloses: boolean;
  };
}

const PAGES_TOP = 50;
const KEYBOARD = 263;
const BAR = 45;
const MARK_HEIGHT = 12;
const OTHER_ANCHOR = 90;

const WORD: AnnotationRecord = {
  key: "WORD2222",
  type: "highlight",
  color: "#2ea8e5",
  comment: null,
  text: null,
  parentKey: "RGRPDF24",
  pageLabel: "1",
  sortIndex: "00000|000000|00000",
  tags: [],
  position: parseAnnotationPosition(
    { pageIndex: 0, rects: [[200, 610, 240, 630]] },
    "application/pdf",
  ),
  version: null,
  lock: null,
};

const capture = (key: string) =>
  captureSelection({
    key: key as NewAnnotationKey,
    captured: {
      pageIndex: 0,
      rects: [[58.054, 601.98, 211.489, 610.112]],
      text: "this process",
    },
    anchorAt: { pageIndex: 0, fx: 0.5, fy: 0.5 },
  });

const setKeyboard = (height: number) =>
  document.documentElement.style.setProperty(
    "--keyboard-height",
    `${height}px`,
  );

async function until(what: string, reached: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    if (reached()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  throw new Error(`Not reached in 2 seconds: ${what}`);
}

const hostResizeReported = () =>
  new Promise((resolve) =>
    new (windowOf(document.body).ResizeObserver)(resolve).observe(
      document.body,
    ),
  );

function openReader(markAt: number) {
  setKeyboard(0);
  const pages = document.body.appendChild(document.createElement("div"));
  pages.style.cssText = `position: fixed; inset: ${PAGES_TOP}px 0 var(--keyboard-height); overflow: auto`;
  const page = pages.appendChild(document.createElement("div"));
  page.style.cssText = "position: relative; height: 3000px";
  const mark = page.appendChild(document.createElement("div"));
  mark.style.cssText = `position: absolute; top: ${markAt - PAGES_TOP}px; left: 200px; width: 40px; height: ${MARK_HEIGHT}px`;
  const surface = {
    registry: makeAtomRegistry(),
    model: makeReaderSurfaceModel(
      initialReaderSurfaceState({
        colors: resolveToolColors({}),
        capability: { kind: "writable" },
        now: Temporal.Instant.from("2026-09-17T10:00:00Z"),
      }),
    ),
  };
  const go = (...steps: readonly Transition[]) => {
    for (const step of steps) update(surface, step);
  };
  go(ingestRecords([WORD]));
  const parent: HoverParent = { hoverPopover: null };
  const shown = { now: true, reads: 0 };
  const told: { wasOpen: boolean }[] = [];
  let inView = true;
  let drawn = 0;
  const text = () => {
    const { top, bottom } = mark.getBoundingClientRect();
    return { top, bottom };
  };
  const variant = (x: number) => ({
    anchor: () => (inView ? { x, y: text().bottom } : null),
    text,
    render: () => {
      drawn++;
      return createElement("input");
    },
  });
  const host = new MarkPopupHost({
    parent,
    doc: () => document,
    viewEl: document.body,
    pagesEl: () => pages,
    scrollBy: (pixels) => {
      pages.scrollTop += pixels;
    },
    paperInView: () => {
      const { top, bottom } = pages.getBoundingClientRect();
      return { top, bottom: bottom - BAR };
    },
    surface,
    shown: () => {
      shown.reads++;
      return shown.now;
    },
    variants: {
      selected: variant(220 + OTHER_ANCHOR),
      create: { ...variant(220), unanchored: (popup) => told.push(popup) },
    },
  });
  return {
    go,
    host,
    pages,
    shown,
    text,
    told,
    drawn: () => drawn,
    popup: () => parent.hoverPopover,
    field: () => parent.hoverPopover?.hoverEl.querySelector("input") ?? null,
    leaveView: () => {
      inView = false;
    },
    [Symbol.dispose]: () => {
      host[Symbol.dispose]();
      pages.remove();
    },
  };
}

function idleScroll() {
  using reader = openReader(200);
  const before = reader.shown.reads;
  reader.host.sync();
  reader.host.sync();
  return reader.shown.reads - before;
}

function underAnotherTab() {
  using reader = openReader(200);
  reader.go(capture("NEWMARK2"));
  reader.host.sync();
  const x = () => reader.popup()?.staticPos?.x ?? Number.NaN;
  const from = x();
  reader.shown.now = false;
  const before = reader.drawn();
  reader.go(selectMark(WORD.key));
  const covered = reader.drawn() - before;
  reader.shown.now = true;
  reader.host.sync();
  reader.host.sync();
  return {
    covered,
    back: reader.drawn() - before - covered,
    movedBy: x() - from,
  };
}

function opensOverAnotherTab() {
  using reader = openReader(200);
  reader.shown.now = false;
  reader.go(selectMark(WORD.key));
  return reader.popup() !== null;
}

function outOfView() {
  using reader = openReader(200);
  reader.go(capture("NEWMARK2"));
  reader.leaveView();
  reader.host.sync();
  reader.host.sync();
  return { told: reader.told, open: reader.popup() !== null };
}

async function nextHighlight() {
  using reader = openReader(200);
  reader.go(capture("NEWMARK2"));
  await until("a field for the first highlight", () => reader.field() !== null);
  const first = reader.field()!;
  first.value = "about the first";
  reader.go(capture("NEWMARK3"));
  await until(
    "a new field for the next highlight",
    () => ![null, first].includes(reader.field()),
  );
  return { typed: first.value, next: reader.field()!.value };
}

async function underTheKeyboard() {
  const keyboardTop = window.innerHeight - KEYBOARD;
  using reader = openReader(keyboardTop - 5 - MARK_HEIGHT);
  reader.go(selectMark(WORD.key), setCommenting(true));
  const popup = reader.popup();
  await hostResizeReported();
  const before = reader.text();
  setKeyboard(KEYBOARD);
  await until(
    "a scroll of the pages to the mark",
    () => reader.pages.scrollTop > 0,
  );
  const { top, bottom } = reader.text();
  const scrolled = reader.pages.scrollTop;
  reader.pages.scrollTop = 7;
  reader.go(ingestRecords([{ ...WORD, comment: "typed" }]));
  const scrollOfTheUserStays = scrolled > 7 && reader.pages.scrollTop === 7;
  reader.leaveView();
  reader.host.sync();
  const drawn = reader.drawn();
  reader.go(ingestRecords([{ ...WORD, comment: "saved" }]));
  const drawsAChangeAtTheLowerEdge = reader.drawn() > drawn;
  const keepsTheOpenField = popup !== null && reader.popup() === popup;
  setKeyboard(0);
  reader.host.sync();
  return {
    barAloneCoversMarkBefore:
      before.bottom <= keyboardTop && before.bottom > keyboardTop - BAR,
    markIsAboveBarAfter: top >= PAGES_TOP && bottom <= keyboardTop - BAR,
    scrollOfTheUserStays,
    keepsTheOpenField,
    drawsAChangeAtTheLowerEdge,
    openAfterItCloses: reader.popup() !== null,
  };
}

export async function run(): Promise<MarkPopupHostReport> {
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = ".hover-popover { position: fixed; overflow: auto }";
  return {
    looksAtIdleScroll: idleScroll(),
    drawnForTheOtherTab: underAnotherTab(),
    opensOverTheOtherTab: opensOverAnotherTab(),
    leftTheView: outOfView(),
    nextHighlight: await nextHighlight(),
    keyboard: await underTheKeyboard(),
  };
}
