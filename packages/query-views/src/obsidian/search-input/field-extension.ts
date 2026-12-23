import type { FieldMark, FieldMarkKind } from "#core/search-input/field.ts";
import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
} from "@codemirror/commands";
import type { Extension } from "@codemirror/state";
import {
  Annotation,
  EditorState,
  Prec,
  StateEffect,
  StateField,
} from "@codemirror/state";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { Decoration, EditorView, keymap, ViewPlugin } from "@codemirror/view";

import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { composing } from "@zotlit/ui";

import { textMarks } from "#core/search-input/field.ts";

interface Span {
  readonly from: number;
  readonly to: number;
}

type MarkKind = FieldMarkKind | "folded";

const ERROR_LINE = cn(
  "zt:underline zt:decoration-wavy zt:decoration-(--text-error) zt:decoration-1 zt:underline-offset-2",
);

const MARK_CLASSES: { readonly [Kind in MarkKind]: string } = {
  word: "",
  phrase: cn("zt:text-accent-text"),
  excluded: cn("zt:line-through zt:decoration-(--text-error) zt:decoration-1"),
  key: cn("zt:text-(--text-muted)"),
  value: cn(
    "zt:rounded-xs zt:bg-primary-soft zt:box-decoration-clone zt:in-data-[search-mark=excluded]:bg-destructive/15",
  ),
  or: cn("zt:font-semibold zt:text-accent-text"),
  "skipped-or": cn("zt:text-(--text-muted)"),
  parenthesis: cn("zt:font-semibold zt:text-accent-text"),
  unknown: ERROR_LINE,
  fault: ERROR_LINE,
  folded: cn("zt:invisible"),
};

const KEEP_MINUS = Decoration.mark({ class: cn("zt:whitespace-nowrap") });

const decorate = (
  marks: readonly { from: number; to: number; kind: MarkKind }[],
) =>
  Decoration.set(
    marks.flatMap(({ from, to, kind }) => [
      Decoration.mark({
        class: MARK_CLASSES[kind],
        attributes: { "data-search-mark": kind },
      }).range(from, to),
      ...(kind === "excluded"
        ? [KEEP_MINUS.range(from, Math.min(from + 2, to))]
        : []),
    ]),
    true,
  );

export const setAnswerMarks = StateEffect.define<readonly FieldMark[]>();
export const hideParts = StateEffect.define<readonly Span[]>();

interface Overlay {
  readonly answer: readonly FieldMark[];
  readonly folded: readonly Span[];
}

const mapped = <Mark extends Span>(
  marks: readonly Mark[],
  update: { mapPos: (pos: number, assoc: number) => number },
) =>
  marks.flatMap((mark) => {
    const from = update.mapPos(mark.from, 1);
    const to = update.mapPos(mark.to, -1);
    return from < to ? [{ ...mark, from, to }] : [];
  });

const overlay = StateField.define<Overlay>({
  create: () => ({ answer: [], folded: [] }),
  update({ answer, folded }, tr) {
    let next: Overlay = tr.docChanged
      ? { answer: mapped(answer, tr.changes), folded: [] }
      : { answer, folded };
    for (const effect of tr.effects) {
      if (effect.is(setAnswerMarks)) next = { ...next, answer: effect.value };
      if (effect.is(hideParts)) next = { ...next, folded: effect.value };
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, ({ answer, folded }) =>
      decorate([
        ...answer,
        ...folded.map((span) => ({ ...span, kind: "folded" as const })),
      ]),
    ),
});

const refresh = StateEffect.define<null>();

const textHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorate(textMarks(view.state.doc.toString()));
    }
    update(update: ViewUpdate) {
      const refreshed = update.transactions.some((tr) =>
        tr.effects.some((effect) => effect.is(refresh)),
      );
      if (!update.docChanged && !refreshed) return;
      this.decorations = update.view.composing
        ? this.decorations.map(update.changes)
        : decorate(textMarks(update.state.doc.toString()));
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      compositionend(_event, view) {
        queueMicrotask(() => view.dispatch({ effects: refresh.of(null) }));
      },
    },
  },
);

const LINE_BREAKS = /[ \t]*\n+[ \t]*/gu;

const oneLine = EditorState.transactionFilter.of((tr) => {
  if (tr.newDoc.lines === 1) return tr;
  const changes = Array.from(
    tr.newDoc.toString().matchAll(LINE_BREAKS),
    ({ index, 0: lineBreak }) => ({
      from: index,
      to: index + lineBreak.length,
      insert: " ",
    }),
  );
  return [tr, { changes, sequential: true }];
});

export const skipOnChange = Annotation.define<true>();

export const replaceText = (view: EditorView, text: string) =>
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    selection: { anchor: text.length },
    annotations: [skipOnChange.of(true), isolateHistory.of("full")],
  });

export const clearText = (view: EditorView) =>
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length },
    annotations: isolateHistory.of("full"),
    userEvent: "delete",
  });

/** Gives each key to the completion first. A key of an input method, or with Mod or Alt, stays with the text. */
export const completionKeys = (
  onKey: (event: KeyboardEvent, view: EditorView) => boolean,
) =>
  Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (composing(event) || view.composing) return false;
        if (event.altKey || event.ctrlKey || event.metaKey) return false;
        if (!onKey(event, view)) return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
    }),
  );

const submitOnEnter = (onEnter: (text: string) => void) =>
  Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.key !== "Enter" || composing(event)) return false;
        if (event.altKey || event.ctrlKey || event.metaKey) return false;
        event.preventDefault();
        onEnter(view.state.doc.toString());
        return true;
      },
    }),
  );

export const searchFieldExtension = (
  onEnter: (text: string) => void,
): Extension => [
  textHighlight,
  overlay,
  oneLine,
  history(),
  submitOnEnter(onEnter),
  keymap.of([
    ...defaultKeymap.filter(({ key }) => key?.includes("Enter") !== true),
    ...historyKeymap,
  ]),
  EditorView.lineWrapping,
];
