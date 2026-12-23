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
import type { ValuesRead } from "#core/search-input/values.ts";
import type { YearCursor } from "#core/search-input/year.ts";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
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

import {
  chooseYears,
  keyStep,
  moved,
  NO_COMPLETION,
  press,
  toggleCollection,
} from "#core/search-input/completion.ts";
import { KEY_LABELS } from "#core/search-input/field.ts";
import { popupOf } from "#core/search-input/popup.ts";
import { readsPlace } from "#core/search-input/values.ts";

/** What a view gives to a search field that completes keys and values. */
export interface SearchCompletion {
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
  /** True once the person went into the popup with a key. */
  readonly entered: boolean;
  /** True while the shown values are of an older question. */
  readonly waiting: boolean;
}

export interface CompletionHandle {
  readonly open: OpenPopup | null;
  /** Follows the text and the caret of the field. */
  readonly follow: (update: ViewUpdate) => void;
  /** True when the completion took the key. */
  readonly onKey: (event: KeyPress, view: EditorView) => boolean;
  readonly press: (cell: Cell) => void;
  readonly toggle: (cell: CollectionCell) => void;
  readonly chooseYears: (cursor: YearCursor) => void;
}

const onLastLine = (view: EditorView): boolean => {
  const { main } = view.state.selection;
  const below = view.moveVertically(main, true).head;
  return below === main.head || below === view.state.doc.length;
};

export function useCompletion(
  completion: SearchCompletion | undefined,
  view: RefObject<EditorView | null>,
  focused: boolean,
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
    const popupNow = (state: Completion): Popup | null => {
      const { place, text } = state;
      const { read: last } = asked.current;
      const values =
        place._tag === "Value" && last && readsPlace(last, place)
          ? last.values
          : null;
      return popupOf({ text, place, values }, choices(), state);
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
      onKey(event: KeyPress, editor: EditorView) {
        const state = latest.current;
        if (!asked.current.completion) return false;
        const popup = popupNow(state);
        if (popup === null) return false;
        if (state.shows !== "open") {
          if (
            event.key !== "ArrowDown" ||
            event.shiftKey ||
            !onLastLine(editor)
          )
            return false;
          put({ ...state, shows: "open" });
          return true;
        }
        const step = keyStep(popup, state, event);
        if (step === null) return false;
        take(step);
        return true;
      },
    };
  });

  const { place, shows } = shown;
  const isOpen = focused && shows === "open";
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
    const popup = isOpen ? handle.popupNow(shown) : null;
    return (
      popup && {
        popup,
        active: shown.active ?? popup.preselected,
        entered: shown.active !== null,
        waiting: read?.reading === true && popup.body._tag !== "Reading",
      }
    );
    // The popup of a place follows the read of its values.
  }, [isOpen, shown, read, handle]);

  return { ...handle, open };
}
