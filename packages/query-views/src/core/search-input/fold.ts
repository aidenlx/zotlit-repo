import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SearchMark } from "@zotlit/shared/search-string";
import { SEARCH_KEYS, searchMarks } from "@zotlit/shared/search-string";

/** A word or a condition of the text, which the folded field counts when it hides it. */
export interface FoldPart {
  readonly from: number;
  readonly to: number;
  readonly filter: boolean;
}

export interface PlacedPart extends FoldPart {
  /** The visual line of its end, from 0. */
  readonly line: number;
  /** The inline offset of its end from the start of the line. */
  readonly end: number;
}

export interface Fold {
  readonly hidden: readonly FoldPart[];
  readonly sign: string;
}

const holds = (outer: SearchMark, inner: SearchMark) =>
  outer !== inner && outer.from <= inner.from && inner.to <= outer.to;

export function foldParts(text: string): FoldPart[] {
  const marks = searchMarks(text, SEARCH_KEYS);
  const keys = marks.filter(({ kind }) => kind === "key");
  const excluded = marks.filter(({ kind }) => kind === "excluded");
  return marks.flatMap(({ from, to, kind }, index): FoldPart[] => {
    const mark = marks[index]!;
    switch (kind) {
      case "word":
      case "phrase":
        return [{ from, to, filter: false }];
      case "excluded":
        return [{ from, to, filter: keys.some((key) => holds(mark, key)) }];
      case "key":
        return excluded.some((outer) => holds(outer, mark))
          ? []
          : [
              {
                from,
                to:
                  marks.find(
                    (value) => value.kind === "value" && value.from === to,
                  )?.to ?? to,
                filter: true,
              },
            ];
      default:
        return [];
    }
  });
}

function sign(hidden: readonly FoldPart[]): string {
  const filters = hidden.filter(({ filter }) => filter).length;
  const words = hidden.length - filters;
  if (filters > 0 && words > 0)
    return m.search_input_fold_both({
      filters: m.search_input_fold_filters({ count: filters }),
      words: m.search_input_fold_words({ count: words }),
    });
  if (filters + words === 0) return "…";
  return m.search_input_fold_one({
    part:
      filters > 0
        ? m.search_input_fold_filters({ count: filters })
        : m.search_input_fold_words({ count: words }),
  });
}

/** The folded field shows two lines: it hides each part that ends below them or under the sign at the end of the second line, and the sign counts them. */
export function foldOf(parts: readonly PlacedPart[], signStart: number): Fold {
  const hidden = parts
    .filter(({ line, end }) => line >= 2 || (line === 1 && end > signStart))
    .map(({ from, to, filter }) => ({ from, to, filter }));
  return { hidden, sign: sign(hidden) };
}
