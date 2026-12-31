import type { App } from "obsidian";
import { Scope } from "obsidian";

import { holdScopeWhileFocused } from "@zotlit/obsidian-kit/focus-scope.ts";
import type { FocusScope } from "@zotlit/obsidian-kit/focus-scope.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { composing } from "@zotlit/ui/ime.ts";

import { readingAngle } from "./free-text-layout.ts";
import type { TextDraft } from "./reader-surface-state.ts";
import type { MeasuredFont, PageGeometry } from "./render.ts";
import {
  darken,
  pageUnitSize,
  pixelsPerPdfPoint,
  unitPointOf,
} from "./render.ts";

export interface TextDraftEvents {
  input: (text: string) => void;
  finish: () => void;
}

const holds = new WeakMap<HTMLTextAreaElement, FocusScope>();

export function createTextDraftArea(
  document_: Document,
  { input, finish }: TextDraftEvents,
  keys: Pick<App, "scope" | "keymap">,
): HTMLTextAreaElement {
  const area = document_.win.createEl("textarea");
  area.classList.add(themeHook.pdfTextDraft);
  area.dir = "auto";
  area.spellcheck = false;
  area.addEventListener("input", () => input(area.value));
  const scope = new Scope(keys.scope);
  scope.register([], "Escape", (event) => {
    if (composing(event)) return;
    finish();
    return false;
  });
  holds.set(area, holdScopeWhileFocused(area, scope, { keymap: keys.keymap }));
  area.addEventListener("blur", () => {
    queueMicrotask(() => {
      if (area.isConnected) finish();
    });
  });
  for (const type of ["pointerdown", "pointerup", "click"] as const)
    area.addEventListener(type, (event) => event.stopPropagation());
  return area;
}

/** Where a draft stands: its corner in percent of the page, and its box and font in PDF points with the scale to pixels. */
export function textDraftBox(
  page: PageGeometry,
  {
    box: [left, bottom, right, top],
    fontSize,
  }: Pick<TextDraft, "box" | "fontSize">,
) {
  const unit = pageUnitSize(page);
  const corner = unitPointOf(page, [left, top]);
  return {
    left: (corner.x / unit.width) * 100,
    top: (corner.y / unit.height) * 100,
    width: right - left,
    height: top - bottom,
    fontSize,
    angle: readingAngle(
      (x, y) => {
        const { x: px, y: py } = unitPointOf(page, [x, y]);
        return [px, py];
      },
      left,
      top,
    ),
    scale: pixelsPerPdfPoint(page),
  };
}

export function placeTextDraft(
  area: HTMLTextAreaElement,
  page: PageGeometry,
  { draft, font }: { draft: TextDraft; font: MeasuredFont },
): void {
  const box = textDraftBox(page, draft);
  area.setCssProps({
    "--zt-text-draft-left": `${box.left}%`,
    "--zt-text-draft-top": `${box.top}%`,
    "--zt-text-draft-width": `${box.width}px`,
    "--zt-text-draft-height": `${box.height}px`,
    "--zt-text-draft-angle": `${box.angle}deg`,
    "--zt-text-draft-scale": String(box.scale),
    "--zt-text-draft-font-family": font.family,
    "--zt-text-draft-font-size": `${box.fontSize}px`,
    "--zt-text-draft-color": darken(draft.color),
  });
  if (area.value !== draft.text) area.value = draft.text;
  area.readOnly = draft.step === "saving";
}

export function removeTextDraftArea(area: HTMLTextAreaElement): void {
  const focused = area.doc.activeElement === area;
  const textLayer =
    area.parentElement?.querySelector<HTMLElement>(".textLayer");
  holds.get(area)?.[Symbol.dispose]();
  holds.delete(area);
  area.remove();
  if (focused) textLayer?.focus({ preventScroll: true });
}
