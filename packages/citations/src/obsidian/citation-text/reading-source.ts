import type {
  ElementCitation,
  NoteScanRecord,
} from "#worker/citation-index/scan-note.ts";
import { decodeHTMLStrict } from "entities/decode";

import { MARKDOWN_ESCAPE_OR_REFERENCE } from "#worker/citation-index/display.ts";

function literalEscapes(source: string) {
  let removed = 0;
  const offsets = new Set<number>();
  const text = source.replaceAll(
    MARKDOWN_ESCAPE_OR_REFERENCE,
    (match, escaped: string | undefined, at: number) => {
      const value = escaped ?? decodeHTMLStrict(match);
      if (value === "@" || value === "[" || value === "]" || value === "\\")
        offsets.add(at - removed);
      removed += match.length - value.length;
      return value;
    },
  );
  if (offsets.size === 0) return;
  return (part: string) => {
    if (!part.includes("@")) return;
    const start = text.indexOf(part);
    if (start < 0) return;
    const escaped = new Set<number>();
    for (const at of offsets)
      if (at >= start && at < start + part.length) escaped.add(at - start);
    for (
      let next = text.indexOf(part, start + 1);
      next >= 0;
      next = text.indexOf(part, next + 1)
    ) {
      for (let i = 0; i < part.length; i++)
        if (offsets.has(next + i) !== escaped.has(i)) return;
    }
    return escaped;
  };
}

export function readingSource(
  text: string,
  groups: NoteScanRecord["citations"],
) {
  const lines = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
    lines.push(at + 1);
  const ordered = groups.toSorted((a, b) => a.start - b.start);
  return {
    text,
    escapes: literalEscapes(text),
    range(start: number, end: number) {
      return {
        from: lines[start] ?? text.length,
        to: lines[end + 1] ?? text.length,
      };
    },
    resolveDisplay(from: number, group: ElementCitation) {
      const start = from + group.start;
      const end = start + group.source.length;
      const [original] = this.within(start, end);
      return original?.start === start &&
        original.end === end &&
        original.display
        ? { ...group, display: original.display }
        : group;
    },
    within(from: number, to: number) {
      let lo = 0,
        hi = ordered.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (ordered[mid]!.start < from) lo = mid + 1;
        else hi = mid;
      }
      let end = lo;
      while (end < ordered.length && ordered[end]!.end <= to) end++;
      return ordered.slice(lo, end);
    },
  };
}
