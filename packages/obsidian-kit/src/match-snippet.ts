import type { Ranges, Segment } from "@zotlit/plugin-kernel/match-snippet.ts";
import { matchSnippet } from "@zotlit/plugin-kernel/match-snippet.ts";

export const SNIPPET_BUDGET = 60;

export function appendSegments(
  el: HTMLElement,
  segments: readonly Segment[],
): void {
  for (const { text, marked } of segments) {
    if (marked) el.createSpan({ cls: "suggestion-highlight", text });
    else el.append(text);
  }
}

export function renderSnippet(
  el: HTMLElement,
  text: string,
  {
    ranges,
    budget = SNIPPET_BUDGET,
  }: { ranges: Ranges | null; budget?: number },
): void {
  if (!ranges || ranges.length === 0) el.append(text);
  else appendSegments(el, matchSnippet(text, ranges, budget));
}
