// The columns of a table are counted in display width (doclayout's charWidth).
const WIDE =
  /^(?:[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\ua4cf\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6b\uff01-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}])$/u;
const ZERO = /^[\p{Mn}\p{Me}\u200b-\u200f]$/u;
const width = (ch: string) =>
  ch < "\u0300" ? 1 : ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;

/** splitTextByIndices: the part before the first column, and the parts from there, as offsets. */
export function splitByWidths(s: string, at: number[]): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  let before = 0;
  for (const index of at) {
    const from = i;
    let w = 0;
    while (i < s.length && w < index - before) {
      const ch = String.fromCodePoint(s.codePointAt(i)!);
      w += width(ch);
      i += ch.length;
    }
    out.push([from, i]);
    before = index;
  }
  out.push([i, s.length]);
  return out;
}

export interface CellLine {
  readonly row: number;
  readonly from: number;
  readonly to: number;
}

/** traceLines of gridtables 0.1.1: the cells of a grid table, in reading order. */
export function gridRows(lines: string[]): CellLine[][] | null {
  if (lines.length < 2 || !/^\+(?::?-+:?\+)+\s*$/.test(lines[0]!)) return null;
  // Each place of the grid is the offset of its character in the line, or -1 after the end.
  const rows = lines.map((raw) => {
    const s = raw.trimEnd();
    const chars: string[] = [];
    const offsets: number[] = [];
    for (let i = 0; i < s.length;) {
      const ch = String.fromCodePoint(s.codePointAt(i)!);
      const w = width(ch);
      if (w > 0) {
        chars.push(ch);
        offsets.push(i);
      }
      if (w === 2) {
        chars.push("");
        offsets.push(i + ch.length);
      }
      i += ch.length;
    }
    offsets.push(s.length);
    return { chars, offsets, raw: s };
  });
  const columns = Math.max(...rows.map((r) => r.chars.length));
  const normal = new Set([0]);
  rows.forEach(
    (row, r) =>
      /^\+(?::?=+:?\+)+$/.test(row.raw) &&
      row.chars.length + 1 >= columns &&
      normal.add(r),
  );
  const at = (r: number, c: number): string | null => {
    const ch = rows[r]!.chars[c];
    return ch === undefined
      ? null
      : normal.has(r) && (ch === "=" || ch === ":")
        ? "-"
        : ch;
  };
  const cells = new Map<string, CellLine[]>();
  const corners = new Map([["0,0", [0, 0] as [number, number]]]);
  const order: { top: number; left: number; lines: CellLine[] }[] = [];
  const seen = new Set<string>();
  const trace = (top: number, left: number): [number, number] | null => {
    for (let right = left + 1; right < columns; right++) {
      const ch = at(top, right);
      if (ch === "-") continue;
      if (ch !== "+") return null;
      down: for (let bottom = top + 1; bottom < rows.length; bottom++) {
        const side = at(bottom, right);
        if (side === "+") {
          if (at(bottom, left) !== "+") continue;
          for (let c = left + 1; c < right; c++)
            if (at(bottom, c) !== "+" && at(bottom, c) !== "-") continue down;
          for (let r = top + 1; r < bottom; r++)
            if (at(r, left) !== "+" && at(r, left) !== "|") continue down;
          return [bottom, right];
        }
        if (side !== "|" && right !== columns - 1) break;
      }
      if (right + 1 < columns && at(top, right + 1) === null)
        for (let bottom = top + 1; bottom < rows.length; bottom++) {
          if (at(bottom, left) !== "+") continue;
          let ok = true;
          for (let c = left + 1; c < columns && ok; c++)
            ok = [null, "+", "-"].includes(at(bottom, c));
          if (ok) return [bottom, columns - 1];
        }
    }
    return null;
  };
  while (corners.size > 0) {
    const [key, [top, left]] = [...corners].sort(([, a], [, b]) =>
      a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1],
    )[0]!;
    corners.delete(key);
    seen.add(key);
    const end = trace(top, left);
    if (!end || cells.has(key)) continue;
    const [bottom, right] = end;
    const content: CellLine[] = [];
    for (let r = top + 1; r < bottom; r++) {
      const { offsets } = rows[r]!;
      const place = (c: number) => offsets[Math.min(c, offsets.length - 1)]!;
      content.push({
        row: r,
        from: place(left + 1),
        to: Math.max(place(left + 1), place(right)),
      });
    }
    cells.set(key, content);
    order.push({ top, left, lines: content });
    for (const [r, c] of [
      [top, right],
      [bottom, left],
    ] as [number, number][])
      if (!seen.has(`${r},${c}`)) corners.set(`${r},${c}`, [r, c]);
  }
  if (order.length === 0) return null;
  return order
    .sort((a, b) => (a.top !== b.top ? a.top - b.top : a.left - b.left))
    .map((cell) => cell.lines);
}
