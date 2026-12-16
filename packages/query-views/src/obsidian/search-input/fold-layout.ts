import type { Fold, PlacedPart } from "#core/search-input/fold.ts";
import type { EditorView } from "@codemirror/view";
import { Direction } from "@codemirror/view";

import { FOLDED_LINES, foldOf, foldParts } from "#core/search-input/fold.ts";

export function measureFold(view: EditorView, sign: HTMLElement): Fold | null {
  const { doc } = view.state;
  const first = view.coordsAtPos(0, 1);
  const last = view.coordsAtPos(doc.length, -1);
  if (!first || !last) return null;
  const lineOf = (top: number) =>
    Math.round((top - first.top) / view.defaultLineHeight);
  if (lineOf(last.top) < FOLDED_LINES) return null;
  const content = view.contentDOM.getBoundingClientRect();
  const rtl = view.textDirection === Direction.RTL;
  const offset = (x: number) => (rtl ? content.right - x : x - content.left);
  const parts = foldParts(doc.toString()).flatMap((part): PlacedPart[] => {
    const end = view.coordsAtPos(part.to, -1);
    return end
      ? [
          {
            ...part,
            endLine: lineOf(end.top),
            endOffset: offset(rtl ? end.left : end.right),
          },
        ]
      : [];
  });
  const style = getComputedStyle(sign);
  const rect = sign.getBoundingClientRect();
  const signEnd = offset(rtl ? rect.left : rect.right);
  const padding =
    Number.parseFloat(style.paddingInlineStart) +
    Number.parseFloat(style.paddingInlineEnd);
  const context = sign.ownerDocument.createElement("canvas").getContext("2d");
  if (!context) return null;
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const signStart = (text: string) =>
    signEnd - padding - context.measureText(text).width;
  return foldOf(parts, signStart(foldOf(parts, Infinity).sign));
}
