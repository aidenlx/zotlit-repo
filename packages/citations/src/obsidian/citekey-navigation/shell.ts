import type { HoverParent, Workspace } from "obsidian";
import { Keymap } from "obsidian";

import type { CitationHoverGesture } from "./hover.ts";
import { CITEKEY_HOVER_SOURCE, hoverEditingMode } from "./hover.ts";
import type { NavigationAction, NavigationGesture } from "./intent.ts";

export type GestureSurface = Pick<NavigationGesture, "surface" | "editorMode">;

export function mouseGesture(
  event: MouseEvent,
  action: NavigationAction,
  where: GestureSurface,
): NavigationGesture {
  const button =
    action === "hover" ? "none" : event.button === 1 ? "middle" : "left";
  return {
    action,
    button,
    mod: Keymap.isModifier(event, "Mod"),
    shift: event.shiftKey,
    alt: event.altKey,
    surface: where.surface,
    editorMode: where.editorMode,
    pane: button === "middle" ? "tab" : Keymap.isModEvent(event),
  };
}

export function hoverGesture(
  event: MouseEvent,
  where: GestureSurface,
): CitationHoverGesture {
  return {
    pointerType: (event as Partial<PointerEvent>).pointerType,
    mod: Keymap.isModifier(event, "Mod"),
    mode: hoverEditingMode(where),
  };
}

interface CitekeyHoverLink {
  event: MouseEvent;
  hoverParent: HoverParent;
  targetEl: HTMLElement;
  linktext: string;
  sourcePath: string;
}

export function triggerCitekeyHover(
  workspace: Pick<Workspace, "trigger">,
  link: CitekeyHoverLink,
): void {
  workspace.trigger("hover-link", { ...link, source: CITEKEY_HOVER_SOURCE });
}
