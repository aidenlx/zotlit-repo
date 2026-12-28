import type { HistoryDirection } from "#obsidian/annotation-repository/service.ts";
import type { Scope } from "obsidian";

import { registerKeymap } from "@zotlit/obsidian-kit/disposables.ts";

import { inTextEntry } from "#obsidian/pdf-annotation-editor/capability-affordance.ts";
import { historyVerbOf } from "#obsidian/pdf-annotation-editor/reader-keymap.ts";

export const CARD_SELECTOR = ".zt-annot-card";

/** An answer on a card removes the button with the focus. The body has it then. */
function isOnCards(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.matches("body") || target.closest(CARD_SELECTOR) !== null;
}

export function mountCardHistoryKeys(
  scope: Scope,
  step: (direction: HistoryDirection) => void,
  platform: { isMacOS: boolean },
): Disposable {
  return registerKeymap(scope, null, null, (event) => {
    if (inTextEntry(event.target)) return;
    if (!isOnCards(event.target)) return;
    const verb = historyVerbOf(event, platform.isMacOS);
    if (!verb) return;
    if (!event.repeat) step(verb);
    return false;
  });
}
