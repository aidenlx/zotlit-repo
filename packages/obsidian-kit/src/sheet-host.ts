import type { App } from "obsidian";
import { Scope } from "obsidian";

import { composing } from "@zotlit/ui/ime.ts";
import type {
  Detent,
  DragSamples,
  SheetDetents,
} from "@zotlit/ui/sheet-drag.ts";
import { dragOffset, releaseVelocity, settle } from "@zotlit/ui/sheet-drag.ts";

import { BackStep } from "./back-step.ts";
import type { Extent } from "./field-scroll-delta.ts";
import { fieldScrollDelta } from "./field-scroll-delta.ts";
import { keyboardHeight } from "./keyboard-height.ts";
import { observeResize } from "./observe-resize.ts";
import { pointerDrag } from "./pointer-drag.ts";

export function holdFocusAndKeys(
  app: App,
  sheet: HTMLElement | null,
  onLeave: (reason: "escape" | "back") => void,
): () => void {
  const back = new BackStep(app, () => onLeave("back"));
  back.open();
  const scope = new Scope(app.scope);
  scope.register([], "Escape", (event) => {
    if (composing(event)) return;
    onLeave("escape");
    return false;
  });
  app.keymap.pushScope(scope);
  sheet?.focus({ preventScroll: true });
  return () => {
    app.keymap.popScope(scope);
    back.close();
  };
}

const sidebarOpen = (workspace: HTMLElement) =>
  workspace.matches(".is-primary-sidedock-open, .is-secondary-sidedock-open");

const isSidebarWindow = ({ body }: Document) =>
  body.hasClass("is-sidebar-web-view");

export function watchSidebars(
  { workspace }: App,
  doc: Document,
  onPlaceLost: () => void,
): () => void {
  const { containerEl } = workspace;
  // Obsidian closes one sidebar of a phone when it opens the other.
  const own = isSidebarWindow(doc)
    ? [workspace.leftSplit, workspace.rightSplit].find((s) => !s.collapsed)
    : undefined;
  let before = sidebarOpen(containerEl);
  const sidebars = new MutationObserver(() => {
    const now = sidebarOpen(containerEl);
    if (own ? own.collapsed : now && !before) onPlaceLost();
    before = now;
  });
  sidebars.observe(containerEl, { attributeFilter: ["class"] });
  return () => sidebars.disconnect();
}

export function hideNavbar(app: App): () => void {
  const bar = app.mobileNavbar;
  if (!bar) return () => {};
  bar.hide();
  // Obsidian puts its bar back each time that the keyboard closes.
  const returned = new MutationObserver(() => bar.hide());
  returned.observe(app.dom.appContainerEl, { childList: true });
  return () => {
    returned.disconnect();
    bar.show();
  };
}

/** Obsidian takes the native bar of a sidebar window away, and gives the window Back and the touches of the whole screen, while its body has a modal container. */
export function liftSidebar(doc: Document): () => void {
  if (!isSidebarWindow(doc)) return () => {};
  const lift = doc.body.createDiv("modal-container");
  lift.hide();
  return () => lift.remove();
}

const scrolls = (el: Element) =>
  ["auto", "scroll"].includes(el.win.getComputedStyle(el).overflowY);

function caretOf(field: Element): Extent | undefined {
  const selection = field.doc.getSelection();
  if (!selection?.anchorNode || !field.contains(selection.anchorNode)) return;
  const range = selection.getRangeAt(0);
  const [caret] = range.getClientRects();
  if (caret) return caret;
  // The caret of an empty line has no box, so its line stands for it.
  const { startContainer: line } = range;
  return line instanceof Element ? line.getBoundingClientRect() : undefined;
}

function roomOf(scroller: Element, field: Element): Extent {
  const { top, bottom } = scroller.getBoundingClientRect();
  const { win } = scroller;
  const covered = win.getComputedStyle(scroller).paddingBottom;
  const margin = Number.parseFloat(win.getComputedStyle(field).scrollMarginTop);
  return {
    top: top + margin,
    bottom: bottom - Number.parseFloat(covered) - margin,
  };
}

const OBSIDIAN_KEYBOARD_SCROLL_MS = 150;

/** The keyboard of a phone does not resize the window, so the browser leaves a focused field behind it. */
export function keepFocusAboveKeyboard(body: HTMLElement): () => void {
  const showField = () => {
    const field = body.doc.activeElement;
    if (!field || !body.contains(field) || keyboardHeight(body.doc) === 0)
      return;
    for (
      let el = field.parentElement;
      el && body.contains(el);
      el = el.parentElement
    )
      if (scrolls(el))
        el.scrollTop += fieldScrollDelta({
          field: field.getBoundingClientRect(),
          caret: caretOf(field),
          room: roomOf(el, field),
        });
  };
  const roomChange = observeResize(body, [body], showField);
  // The tap that moves the focus places the caret and clicks after this event.
  const onFocusMove = () => body.win.requestAnimationFrame(showField);
  // Obsidian sends the keyboard events to its main window, also for a field in a sidebar, which is another window.
  const main = window;
  // In the frames after this event, Obsidian scrolls the box too, to a place that it measured before the sheet made room. This callback runs after Obsidian's in each frame of the main window.
  const onKeyboard = () => {
    const end = performance.now() + OBSIDIAN_KEYBOARD_SCROLL_MS;
    const frame = (time: number) => {
      showField();
      if (time < end) main.requestAnimationFrame(frame);
    };
    main.requestAnimationFrame(frame);
  };
  body.addEventListener("focusin", onFocusMove);
  main.addEventListener("keyboardWillShow", onKeyboard);
  return () => {
    roomChange[Symbol.dispose]();
    body.removeEventListener("focusin", onFocusMove);
    main.removeEventListener("keyboardWillShow", onKeyboard);
  };
}

export interface SheetDrag {
  readonly app: App;
  readonly sheet: HTMLElement;
  readonly handle: HTMLElement;
  readonly press: PointerEvent;
  readonly detents: SheetDetents;
  readonly from: Detent;
  readonly offsetProperty: `--${string}`;
  readonly onSettle: (next: Detent) => void;
}

export function dragSheet({
  app,
  sheet,
  handle,
  press,
  detents,
  from,
  offsetProperty,
  onSettle,
}: SheetDrag): AbortController | null {
  if ((press.target as Element).closest('button, [role="button"]')) return null;
  const heights = { half: sheet.win.innerHeight / 2, full: sheet.offsetHeight };
  const controller = new AbortController();
  const samples: DragSamples = [{ atMs: press.timeStamp, dy: 0 }];
  pointerDrag({
    app,
    press,
    axis: "y",
    handle,
    cursor: "is-grabbing",
    controller,
    move: (dy, atMs) => {
      samples.push({ atMs, dy });
      sheet.dataset.dragging = "";
      sheet.style.setProperty(
        offsetProperty,
        `${dragOffset({ detents, heights, from, dy })}px`,
      );
    },
    drop: (dy, atMs) => {
      const velocity = releaseVelocity(samples, { atMs, dy });
      const next = settle({ detents, heights, from, dy, velocity });
      if (next !== from) onSettle(next);
    },
    end: () => {
      delete sheet.dataset.dragging;
      sheet.style.removeProperty(offsetProperty);
    },
  });
  return controller;
}
