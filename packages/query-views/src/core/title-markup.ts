import type { Marked } from "#core/search-view/model.ts";

import { regex } from "@zotlit/config/regex";
import type { Segment } from "@zotlit/plugin-kernel/match-snippet.ts";

export type TitleStyle = "i" | "b" | "sub" | "sup" | "small-caps" | "nocase";

interface StyledSpan {
  readonly style: TitleStyle;
  readonly from: number;
  readonly to: number;
}

/** A text without its tags. The ranges and the spans have the offsets of that text. */
export interface DrawnMarkup extends Marked {
  readonly spans: readonly StyledSpan[];
}

export interface StyledRun {
  readonly text: string;
  readonly styles: readonly TitleStyle[];
}

interface Tag {
  readonly at: number;
  readonly end: number;
}

const OPENING: Readonly<Record<string, TitleStyle>> = {
  "<i>": "i",
  "<b>": "b",
  "<sub>": "sub",
  "<sup>": "sup",
  '<span style="font-variant:small-caps;">': "small-caps",
  '<span class="nocase">': "nocase",
};

const TAG = regex.as(
  '</?(?:i|b|sub|sup)>|<span (?:style="font-variant:small-caps;"|class="nocase")>|</span>',
  "g",
);

const closing = (style: TitleStyle) =>
  style === "small-caps" || style === "nocase" ? "</span>" : `</${style}>`;

/** Reads the tags that Zotero draws in a title. A tag with no partner stays text, as in Zotero. */
export function drawnMarkup({ text, ranges }: Marked): DrawnMarkup {
  const open: (Tag & { readonly style: TitleStyle })[] = [];
  const pairs: { style: TitleStyle; opened: Tag; closed: Tag }[] = [];
  for (const { 0: token, index: at } of text.matchAll(TAG)) {
    const tag = { at, end: at + token.length };
    const style = OPENING[token];
    if (style) {
      open.push({ ...tag, style });
      continue;
    }
    const partner = open.findLastIndex(
      (entry) => closing(entry.style) === token,
    );
    const opened = open[partner];
    if (!opened) continue;
    open.length = partner;
    pairs.push({ style: opened.style, opened, closed: tag });
  }
  if (pairs.length === 0) return { text, ranges, spans: [] };
  const tags = pairs
    .flatMap(({ opened, closed }) => [opened, closed])
    .toSorted((a, b) => a.at - b.at);
  const place = (offset: number) =>
    tags.reduce(
      (to, { at, end }) => to - Math.max(Math.min(offset, end) - at, 0),
      offset,
    );
  let plain = "";
  let from = 0;
  for (const { at, end } of tags) {
    plain += text.slice(from, at);
    from = end;
  }
  return {
    text: plain + text.slice(from),
    ranges: ranges.flatMap(([start, end]): [number, number][] =>
      place(start) < place(end) ? [[place(start), place(end)]] : [],
    ),
    spans: pairs
      .map(({ style, opened, closed }) => ({
        style,
        from: place(opened.end),
        to: place(closed.at),
      }))
      .toSorted((a, b) => (a.from === b.from ? b.to - a.to : a.from - b.from)),
  };
}

/** The runs of each segment, split where a style starts or ends. The segments are the end of the text: a segment in front of it, such as "…", has no style. */
export function styledSegments(
  { text, spans }: DrawnMarkup,
  segments: readonly Segment[],
): readonly {
  readonly marked: boolean;
  readonly runs: readonly StyledRun[];
}[] {
  let at =
    text.length -
    segments.reduce((sum, segment) => sum + segment.text.length, 0);
  return segments.map((segment) => {
    const from = at;
    const to = (at += segment.text.length);
    const cuts = spans
      .flatMap((span) => [span.from, span.to])
      .filter((cut) => cut > from && cut < to);
    const edges = [...new Set([from, ...cuts, to])].toSorted((a, b) => a - b);
    return {
      marked: segment.marked,
      runs: edges.slice(1).map((end, index) => {
        const start = edges[index]!;
        return {
          text: segment.text.slice(start - from, end - from),
          styles: spans
            .filter((span) => span.from <= start && end <= span.to)
            .map(({ style }) => style),
        };
      }),
    };
  });
}
