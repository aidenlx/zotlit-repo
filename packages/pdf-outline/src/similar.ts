interface Keyed {
  readonly key: string;
  readonly keyLength: number;
}

type Range = readonly [
  leftStart: number,
  leftEnd: number,
  rightStart: number,
  rightEnd: number,
];

/** Leaves out each character that is frequent in a long text, as Python's `difflib` does. */
function positionsOf(chars: readonly string[]): Map<string, number[]> {
  const positions = Map.groupBy(chars.keys(), (index) => chars[index]!);
  if (chars.length >= 200)
    for (const [char, { length }] of positions)
      if (length > Math.floor(chars.length / 100) + 1) positions.delete(char);
  return positions;
}

function longestMatch(
  { a, b, positions }: Comparison,
  [aStart, aEnd, bStart, bEnd]: Range,
): { readonly x: number; readonly y: number; readonly length: number } {
  let x = aStart;
  let y = bStart;
  let length = 0;
  let prior = new Map<number, number>();
  for (let i = aStart; i < aEnd; i++) {
    const current = new Map<number, number>();
    for (const j of positions.get(a[i]!) ?? []) {
      if (j < bStart) continue;
      if (j >= bEnd) break;
      const run = (prior.get(j - 1) ?? 0) + 1;
      current.set(j, run);
      if (run > length) {
        length = run;
        x = i - run + 1;
        y = j - run + 1;
      }
    }
    prior = current;
  }
  while (x > aStart && y > bStart && a[x - 1] === b[y - 1]) {
    x--;
    y--;
    length++;
  }
  while (
    x + length < aEnd &&
    y + length < bEnd &&
    a[x + length] === b[y + length]
  )
    length++;
  return { x, y, length };
}

interface Comparison {
  readonly a: readonly string[];
  readonly b: readonly string[];
  readonly positions: ReadonlyMap<string, readonly number[]>;
}

/** Whether `SequenceMatcher.ratio()` of Python's `difflib` is at least 0.75 for the two keys. */
export function similar(left: Keyed, right: Keyed): boolean {
  if (left.key === right.key) return true;
  const total = left.keyLength + right.keyLength;
  const longest = Math.max(left.keyLength, right.keyLength);
  if (
    Math.min(left.keyLength, right.keyLength) < 5 ||
    Math.abs(left.keyLength - right.keyLength) > 0.35 * longest
  )
    return false;
  const a = Array.from(left.key);
  const b = Array.from(right.key);
  const comparison = { a, b, positions: positionsOf(b) };
  let matches = 0;
  const ranges: Range[] = [[0, a.length, 0, b.length]];
  for (let range = ranges.pop(); range; range = ranges.pop()) {
    const [aStart, aEnd, bStart, bEnd] = range;
    const { x, y, length } = longestMatch(comparison, range);
    if (length === 0) continue;
    matches += length;
    if (x > aStart && y > bStart) ranges.push([aStart, x, bStart, y]);
    if (x + length < aEnd && y + length < bEnd)
      ranges.push([x + length, aEnd, y + length, bEnd]);
  }
  return (2 * matches) / total >= 0.75;
}
