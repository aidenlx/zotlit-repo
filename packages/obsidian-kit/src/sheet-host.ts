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

export function watchSidebars(app: App, onOpen: () => void): () => void {
  const { containerEl } = app.workspace;
  let before = sidebarOpen(containerEl);
  const sidebars = new MutationObserver(() => {
    const now = sidebarOpen(containerEl);
    if (now && !before) onOpen();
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
