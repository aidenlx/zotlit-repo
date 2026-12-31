import type { CompletionSource } from "@codemirror/autocomplete";
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionKeymap,
  completionStatus,
  selectedCompletionIndex,
} from "@codemirror/autocomplete";
import type { EditorState, Extension } from "@codemirror/state";
import { Facet, Prec, StateField } from "@codemirror/state";
import type { PluginValue } from "@codemirror/view";
import { EditorView, ViewPlugin, keymap } from "@codemirror/view";

import { composing } from "@zotlit/ui/ime.ts";

export interface FieldPopup {
  readonly accept?: (view: EditorView) => boolean;
  readonly close: (view: EditorView) => boolean;
}

export type FieldPopupRelease = () => void;

export interface FieldPopupKeys {
  readonly view: EditorView;
  readonly accept: () => boolean;
  readonly close: () => boolean;
  readonly released: () => void;
}

export type FieldPopupKeyHost = (keys: FieldPopupKeys) => FieldPopupRelease;

export const fieldPopupKeyHost = Facet.define<
  FieldPopupKeyHost,
  FieldPopupKeyHost | null
>({ combine: (hosts) => hosts[0] ?? null });

export function popupTakesKey(event: KeyboardEvent, view: EditorView): boolean {
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
    return false;
  if (composing(event)) return false;
  if (event.key === "Tab" || event.key === "Enter") return accept(view);
  if (event.key === "Escape") return close(view);
  return false;
}

const popupKeymap = Prec.highest(
  EditorView.domEventHandlers({ keydown: popupTakesKey }),
);

export class HostHold implements PluginValue {
  #release: FieldPopupRelease | null = null;
  readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;

    this.sync();
  }
  update() {
    this.sync();
  }
  sync() {
    const { view } = this;
    const host = view.state.facet(fieldPopupKeyHost);
    const held = host !== null && view.hasFocus && standing(view) !== null;
    if (held && !this.#release) {
      const release: FieldPopupRelease = host({
        view,
        accept: () => accept(view),
        close: () => close(view),
        released: () => {
          if (this.#release === release) this.#release = null;
        },
      });
      this.#release = release;
    } else if (!held) this.destroy();
  }
  destroy() {
    const release = this.#release;
    this.#release = null;
    release?.();
  }
}

const hostHold = ViewPlugin.fromClass(HostHold, {
  eventHandlers: {
    focus() {
      this.sync();
    },
  },
});

export const fieldPopup = Facet.define<(view: EditorView) => FieldPopup | null>(
  { enables: [popupKeymap, hostHold] },
);

function standing(view: EditorView): FieldPopup | null {
  for (const popup of view.state.facet(fieldPopup)) {
    const shown = popup(view);
    if (shown) return shown;
  }
  return null;
}

function accept(view: EditorView): boolean {
  if (view.compositionStarted) return false;
  return standing(view)?.accept?.(view) ?? false;
}

function close(view: EditorView): boolean {
  if (view.compositionStarted) return false;
  return standing(view)?.close(view) ?? false;
}

interface CompletionProgress {
  readonly status: ReturnType<typeof completionStatus>;
  readonly selected: number | null;
}

/** Whether the list is on the screen. A list that updates for the next character stays there, but it has no selected option until the update ends. */
export function listOnScreen(
  before: boolean,
  { status, selected }: CompletionProgress,
): boolean {
  return selected !== null || (before && status === "pending");
}

const progress = (state: EditorState): CompletionProgress => ({
  status: completionStatus(state),
  selected: selectedCompletionIndex(state),
});

const listShown = StateField.define<boolean>({
  create: (state) => listOnScreen(false, progress(state)),
  update: (shown, { state }) => listOnScreen(shown, progress(state)),
});

const completionList = [
  listShown,
  Prec.high(
    fieldPopup.of((view) =>
      view.state.field(listShown)
        ? { accept: acceptCompletion, close: closeCompletion }
        : null,
    ),
  ),
];

export type CompletionPresentation = Pick<
  NonNullable<Parameters<typeof autocompletion>[0]>,
  "tooltipClass" | "optionClass" | "addToOptions"
>;

export function syntaxCompletion(
  source: CompletionSource,
  presentation: CompletionPresentation = {},
): Extension {
  return [
    autocompletion({
      override: [source],
      icons: false,
      defaultKeymap: false,
      ...presentation,
    }),
    Prec.highest(
      keymap.of(
        completionKeymap.filter(
          ({ key }) => key !== "Enter" && key !== "Escape",
        ),
      ),
    ),
    completionList,
  ];
}
