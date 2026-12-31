import type { App, Modifier } from "obsidian";
import { Scope } from "obsidian";

import { inTextEntry } from "./edit-gesture.ts";

export type HistoryVerb = "undo" | "redo";

interface HistoryChord {
  modifiers: readonly Modifier[];
  key: string;
  verb: HistoryVerb;
}

const MAC_CHORDS: readonly HistoryChord[] = [
  { modifiers: ["Meta"], key: "Z", verb: "undo" },
  { modifiers: ["Meta", "Shift"], key: "Z", verb: "redo" },
];

const PC_CHORDS: readonly HistoryChord[] = [
  { modifiers: ["Ctrl"], key: "Z", verb: "undo" },
  { modifiers: ["Ctrl", "Shift"], key: "Z", verb: "redo" },
  { modifiers: ["Ctrl"], key: "Y", verb: "redo" },
];

const MODIFIERS = ["Ctrl", "Meta", "Alt", "Shift"] as const;

export type HistoryKeystroke = Pick<
  KeyboardEvent,
  "altKey" | "ctrlKey" | "key" | "metaKey" | "shiftKey"
>;

const MODIFIER_HELD = {
  Ctrl: (event: HistoryKeystroke) => event.ctrlKey,
  Meta: (event: HistoryKeystroke) => event.metaKey,
  Alt: (event: HistoryKeystroke) => event.altKey,
  Shift: (event: HistoryKeystroke) => event.shiftKey,
} as const;

export function historyChords(isMacOS: boolean): readonly HistoryChord[] {
  return isMacOS ? MAC_CHORDS : PC_CHORDS;
}

export function historyVerbOf(
  event: HistoryKeystroke,
  isMacOS: boolean,
): HistoryVerb | null {
  const chord = historyChords(isMacOS).find(
    ({ modifiers, key }) =>
      // oxlint-disable-next-line zotlit-search/no-lowercase-match -- a key of the keyboard, which no person searches
      key.toLowerCase() === event.key.toLowerCase() &&
      MODIFIERS.every(
        (name) => modifiers.includes(name) === MODIFIER_HELD[name](event),
      ),
  );
  return chord?.verb ?? null;
}

/** What a history key does. `null` leaves the key to what has the focus. */
export function historyStepOf(
  event: HistoryKeystroke & Pick<KeyboardEvent, "repeat">,
  { inText, isMacOS }: { inText: boolean; isMacOS: boolean },
): { step: HistoryVerb | null } | null {
  if (inText) return null;
  const verb = historyVerbOf(event, isMacOS);
  return verb && { step: event.repeat ? null : verb };
}

export interface ReaderKeymapVerbs {
  escape: () => boolean;
  undo: () => void;
  redo: () => void;
  copy: () => boolean;
  selectAll: () => boolean;
}

export function mountReaderKeymap(
  view: { scope: Scope | null; app: App },
  verbs: ReaderKeymapVerbs,
  platform: { isMacOS: boolean },
): () => void {
  const own = view.scope;
  const scope = new Scope(own ?? view.app.scope);
  scope.register(null, null, (event) => {
    if (inTextEntry(event.target)) return;
    const modified =
      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
    if (event.key === "Escape" && !modified && verbs.escape()) return false;
  });
  for (const { modifiers, key } of historyChords(platform.isMacOS)) {
    scope.register([...modifiers], key, (event) => {
      const answer = historyStepOf(event, {
        inText: inTextEntry(event.target),
        isMacOS: platform.isMacOS,
      });
      if (!answer) return;
      if (answer.step) verbs[answer.step]();
      return false;
    });
  }
  scope.register([platform.isMacOS ? "Meta" : "Ctrl"], "C", (event) => {
    if (inTextEntry(event.target)) return;
    if (verbs.copy()) return false;
  });
  scope.register([platform.isMacOS ? "Meta" : "Ctrl"], "A", (event) => {
    if (inTextEntry(event.target)) return;
    if (verbs.selectAll()) return false;
  });
  view.scope = scope;
  return () => {
    if (view.scope === scope) view.scope = own;
  };
}
