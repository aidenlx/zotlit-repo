import type { Fold, PlacedPart } from "#core/search-input/fold.ts";
import type { EditorView } from "@codemirror/view";
import { Direction } from "@codemirror/view";

import { foldOf, foldParts } from "#core/search-input/fold.ts";

/** Places the parts of a field with no focus on its visual lines and folds it to two lines; null when it has two lines or fewer. The sign gets the text of the fold. */
export function measureFold(view: EditorView, sign: HTMLElement): Fold | null {
  view.scrollDOM.scrollTop = 0;
  const { doc } = view.state;
  const first = view.coordsAtPos(0, 1);
  const last = view.coordsAtPos(doc.length, -1);
  if (!first || !last) return null;
  const lineOf = (top: number) =>
    Math.round((top - first.top) / view.defaultLineHeight);
  if (lineOf(last.top) < 2) return null;
  const content = view.contentDOM.getBoundingClientRect();
  const rtl = view.textDirection === Direction.RTL;
  const inline = (rect: { left: number; right: number }) =>
    rtl ? content.right - rect.left : rect.right - content.left;
  const parts = foldParts(doc.toString()).flatMap((part): PlacedPart[] => {
    const end = view.coordsAtPos(part.to, -1);
    return end ? [{ ...part, line: lineOf(end.top), end: inline(end) }] : [];
  });
  const signStart = (text: string) => {
    sign.textContent = text;
    const rect = sign.getBoundingClientRect();
    return rtl ? content.right - rect.right : rect.left - content.left;
  };
  const fold = foldOf(parts, signStart(foldOf(parts, Infinity).sign));
  sign.textContent = fold.sign;
  return fold;
}
