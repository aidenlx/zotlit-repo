import type { ValuePlace } from "#core/search-input/caret.ts";
import type {
  Completion,
  KeyPress,
  Step,
} from "#core/search-input/completion.ts";
import type {
  Cell,
  CollectionCell,
  Popup,
  PopupChoices,
} from "#core/search-input/popup.ts";
import type { ValuesRead } from "#core/search-input/values-read.ts";
import type { YearCursor } from "#core/search-input/year.ts";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import type { App } from "obsidian";
import { Scope } from "obsidian";
import type { RefObject } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  annotationColorsForName,
  annotationColorToName,
} from "@zotlit/db/domain";
import { itemTypeLabel } from "@zotlit/notes/obsidian/profile-selection/describe.ts";
import {
  ANNOTATION_COLORS,
  annotationColorLabel,
} from "@zotlit/plugin-kernel/annotation-colors.ts";
import type { SearchKey } from "@zotlit/shared/search-string";
import { SEARCH_KEYS } from "@zotlit/shared/search-string";
import { composing } from "@zotlit/ui/ime.ts";

import {
  activeCell,
  chooseYears,
  isShown,
  keyStep,
  moved,
  NO_COMPLETION,
  press,
  toggleCollection,
} from "#core/search-input/completion.ts";
import { KEY_LABELS } from "#core/search-input/field.ts";
import { popupOf } from "#core/search-input/popup.ts";
import { answersTyped, readsPlace } from "#core/search-input/values-read.ts";

/** What a view gives to a search field that completes keys and values. */
export interface SearchCompletion {
  readonly app: Pick<App, "scope" | "keymap">;
  readonly read: Atom.Atom<ValuesRead | null>;
  /** Reads the values of a place when the last read does not have them. */
  ask(place: ValuePlace): void;
}

const NO_READ = Atom.make<ValuesRead | null>(null);

/** The list of keys opens after a space once the person pauses this long. */
const KEYS_PAUSE_MS = 400;

export const colorHex = (name: string): string | undefined =>
  annotationColorsForName(name)[0];

const choices = (): PopupChoices => ({
  keyLabels: Object.fromEntries(
    SEARCH_KEYS.map((key) => [key, KEY_LABELS[key]()]),
  ) as { [Key in SearchKey]: string },
  typeLabel: itemTypeLabel,
  colorLabel: (name) => annotationColorLabel(colorHex(name) ?? name),
  colors: ANNOTATION_COLORS.flatMap((hex) => annotationColorToName(hex) ?? []),
});

export interface OpenPopup {
  readonly popup: Popup;
  /** The cell that Enter takes. */
  readonly active: string | null;
  /** True once the person reached the active cell: with a key, or with a press after which the popup stayed. False while it is only the preselected one. */
  readonly reached: boolean;
  /** True while the shown values are of an older question. */
  readonly waiting: boolean;
}

export interface CompletionHandle {
  readonly open: OpenPopup | null;
  readonly follow: (update: ViewUpdate) => void;
  /** Opens the popup from the last line of the field; false when there is nothing to open. */
  readonly openBelow: (view: EditorView) => boolean;
  readonly press: (cell: Cell) => void;
  readonly toggle: (cell: CollectionCell) => void;
  readonly chooseYears: (cursor: YearCursor) => void;
}

const SPAN_KEYS = [
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
];
const POPUP_KEYS = [
  ...SPAN_KEYS,
  "ArrowDown",
  "ArrowUp",
  "Enter",
  "Tab",
  "Escape",
  " ",
];

const onLastLine = (view: EditorView): boolean => {
  const { main } = view.state.selection;
  const below = view.moveVertically(main, true).head;
  return below === main.head || below === view.state.doc.length;
};

export function useCompletion(
  completion: SearchCompletion | undefined,
  view: RefObject<EditorView | null>,
  { focused, lineBelow }: { focused: boolean; lineBelow: boolean },
): CompletionHandle {
  const read = useAtomValue(completion?.read ?? NO_READ);
  const latest = useRef(NO_COMPLETION);
  const [shown, setShown] = useState<Completion>(NO_COMPLETION);
  const asked = useRef({ completion, read });
  useLayoutEffect(() => {
    asked.current = { completion, read };
  });

  const [handle] = useState(() => {
    const put = (next: Completion) => {
      latest.current = next;
      setShown(next);
    };
    const popupNow = (
      state: Completion,
      last = asked.current.read,
    ): Popup | null => {
      const { place, text } = state;
      const known =
        place._tag === "Value" && last && readsPlace(last, place)
          ? { values: last.values, answered: answersTyped(last, place.typed) }
          : { values: null, answered: false };
      return popupOf({ text, place, ...known }, choices(), state);
    };
    const take = (step: Step | null) => {
      const editor = view.current;
      if (!editor || !step) return;
      const { change, keep } = step;
      if (change)
        editor.dispatch({
          changes: { from: change.from, to: change.to, insert: change.insert },
          selection: { anchor: change.caret },
          scrollIntoView: true,
          userEvent: "input.complete",
        });
      put({ ...latest.current, ...keep });
    };
    return {
      popupNow,
      put,
      press: (cell: Cell) => take(press(cell)),
      toggle(cell: CollectionCell) {
        const popup = popupNow(latest.current);
        if (popup) take(toggleCollection(popup, latest.current, cell));
      },
      chooseYears(cursor: YearCursor) {
        const popup = popupNow(latest.current);
        if (popup) take(chooseYears(popup, cursor, null));
      },
      follow(update: ViewUpdate) {
        const { view: editor, state } = update;
        if (!asked.current.completion || editor.composing) return;
        if (update.focusChanged && !editor.hasFocus) {
          put(NO_COMPLETION);
          return;
        }
        if (!editor.hasFocus) return;
        const { main } = state.selection;
        put(
          moved(
            latest.current,
            state.doc.toString(),
            main.empty ? main.head : null,
          ),
        );
      },
      openBelow(editor: EditorView) {
        const state = latest.current;
        if (!asked.current.completion || popupNow(state) === null) return false;
        if (state.shows === "open" || !onLastLine(editor)) return false;
        put({ ...state, shows: "open" });
        return true;
      },
      onKey(event: KeyPress) {
        const popup = popupNow(latest.current);
        const step = popup && keyStep(popup, latest.current, event);
        take(step);
        return step !== null;
      },
    };
  });

  const { place, shows } = shown;
  const isOpen = isShown(shown, { focused, lineBelow });
  useEffect(() => {
    if (isOpen && place._tag === "Value") completion?.ask(place);
  }, [completion, isOpen, place, read]);

  useEffect(() => {
    const win = view.current?.dom.win;
    if (!focused || shows !== "soon" || !win) return;
    const timer = win.setTimeout(
      () => handle.put({ ...latest.current, shows: "open" }),
      KEYS_PAUSE_MS,
    );
    return () => win.clearTimeout(timer);
  }, [focused, shows, handle, view]);

  const open = useMemo((): OpenPopup | null => {
    const popup = isOpen ? handle.popupNow(shown, read) : null;
    return (
      popup && {
        popup,
        active: activeCell(popup, shown),
        reached: shown.active !== null,
        waiting: read?.reading === true && popup.body._tag !== "Reading",
      }
    );
  }, [isOpen, shown, read, handle]);

  const app = completion?.app;
  const opened = open !== null;
  useLayoutEffect(() => {
    if (!app || !opened) return;
    const scope = new Scope(app.scope);
    const onKey = (event: KeyboardEvent) =>
      composing(event) || !handle.onKey(event) ? undefined : false;
    for (const key of POPUP_KEYS) scope.register([], key, onKey);
    for (const key of SPAN_KEYS) scope.register(["Shift"], key, onKey);
    app.keymap.pushScope(scope);
    return () => app.keymap.popScope(scope);
  }, [app, opened, handle]);

  return { ...handle, open };
}
