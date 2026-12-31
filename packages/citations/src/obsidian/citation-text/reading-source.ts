import type { NoteScanRecord } from "#worker/citation-index/scan-note.ts";

function literalEscapes(source: string, escapes: NoteScanRecord["escapes"]) {
  if (!escapes) return;
  const offsets = new Set<number>();
  let text = "",
    cursor = 0;
  for (const { at, length, value } of escapes) {
    text += source.slice(cursor, at);
    if (/^[!-/:-@[-`{-~]$/.test(value)) offsets.add(text.length);
    text += value;
    cursor = at + length;
  }
  text += source.slice(cursor);
  function lookup(part: string) {
    if (!part) return;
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
  }
  return { decoded: text, lookup: offsets.size > 0 ? lookup : undefined };
}

export function readingSource(
  text: string,
  groups: NoteScanRecord["citations"],
  escapes?: NoteScanRecord["escapes"],
) {
  const lines = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
    lines.push(at + 1);
  const ordered = groups.toSorted((a, b) => a.start - b.start);
  const literals = literalEscapes(text, escapes);
  return {
    text,
    decoded: literals?.decoded ?? text,
    escapes: literals?.lookup,
    range(start: number, end: number) {
      return {
        from: lines[start] ?? text.length,
        to: lines[end + 1] ?? text.length,
      };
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
