import type { PdfReader, ReaderCommand, ReaderState } from "#/core/index.ts";
import type { Scope } from "obsidian";
import { Keymap } from "obsidian";

import { composing } from "@zotlit/ui/ime.ts";

import { isFit } from "#/core/state/zoom.ts";

const TEXT_ENTRY = "input, textarea, select, [contenteditable]";
const OWN_ARROWS =
  "[data-zpr-part='sidebar'], [role='toolbar'], [role='separator'], [data-zpr-part='tool-grip']";

function isInside(event: KeyboardEvent, selector: string): boolean {
  const target = event.targetNode;
  return Boolean(target instanceof HTMLElement && target.closest(selector));
}

const inTextEntry = (event: KeyboardEvent) => isInside(event, TEXT_ENTRY);

function plain(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

/** By the place of the key: with Alt a Mac writes another character for a digit. */
const TOOL_KEYS: Readonly<Partial<Record<string, ReaderCommand>>> = {
  Digit1: "take-tool-1",
  Digit2: "take-tool-2",
  Digit3: "take-tool-3",
  Digit4: "take-tool-4",
  Digit5: "take-tool-5",
  Digit6: "take-tool-6",
};

function altAlone(event: KeyboardEvent): boolean {
  return event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

function commandOf(
  event: KeyboardEvent,
  state: ReaderState,
): ReaderCommand | null {
  if (composing(event)) return null;
  if (altAlone(event) && !inTextEntry(event))
    return TOOL_KEYS[event.code] ?? null;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowRight": {
      if (!isFit(state.zoom) || !plain(event) || inTextEntry(event))
        return null;
      if (isInside(event, OWN_ARROWS)) return null;
      if (state.zoom === "column")
        return event.key === "ArrowLeft" ? "previous-column" : "next-column";
      return event.key === "ArrowLeft" ? "previous-page" : "next-page";
    }
    case "Escape":
      return plain(event) ? "escape" : null;
    case "F3":
      if (!state.find.open || event.ctrlKey || event.metaKey || event.altKey)
        return null;
      return event.shiftKey ? "find-previous" : "find-next";
    case "g":
    case "G":
      if (!state.find.open || !Keymap.isModifier(event, "Mod") || event.altKey)
        return null;
      return event.shiftKey ? "find-previous" : "find-next";
    default:
      return null;
  }
}

export function bindReaderKeys(
  scope: Scope,
  reader: (event: KeyboardEvent) => PdfReader | null,
): void {
  scope.register(null, null, (event) => {
    const current = reader(event);
    if (!current) return;
    const command = commandOf(event, current.state.get());
    if (command && current.command(command)) return false;
  });
}
