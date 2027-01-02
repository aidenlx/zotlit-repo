import type { Sides } from "./free-area.ts";

type Point = Pick<Sides, "left" | "top">;
const GAP = 6;
const EDGE = 8;

export function overlap(a: Sides, b: Sides): number {
  return (
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  );
}

export function lineAt({ left, top }: Point, text: readonly Sides[]): Sides {
  let best = Infinity;
  let line: Sides = { left, top, right: left + 1, bottom: top + 1 };
  for (const span of text) {
    const dy = Math.max(0, span.top - top, top - span.bottom);
    if (dy > span.bottom - span.top) continue;
    const distance = dy * 2 + Math.max(0, span.left - left, left - span.right);
    if (distance < best) {
      best = distance;
      line = span;
    }
  }
  if (best === Infinity) return line;
  const height = line.bottom - line.top;
  const row = text.filter((span) => Math.abs(span.top - line.top) < height / 2);
  const run = { ...line };
  for (const span of row.toSorted((a, b) => b.right - a.right)) {
    if (span.right + height >= run.left && span.left <= run.right)
      run.left = Math.min(span.left, run.left);
  }
  for (const span of row.toSorted((a, b) => a.left - b.left)) {
    if (span.left - height <= run.right && span.right >= run.left)
      run.right = Math.max(span.right, run.right);
  }
  return run;
}

export function inSight({
  box,
  target,
  room,
  avoid,
}: {
  readonly box: Sides;
  readonly target: Sides;
  readonly room: Sides;
  readonly avoid: readonly Sides[];
}): boolean {
  return (
    overlap(room, target) > 0 &&
    box.left >= room.left &&
    box.right <= room.right &&
    box.top >= room.top &&
    box.bottom <= room.bottom &&
    !avoid.some((other) => overlap(box, other) > 0)
  );
}

export function beside({
  target,
  text,
  room,
  avoid,
  button,
}: {
  readonly target: Sides;
  readonly text: readonly Sides[];
  readonly room: Sides;
  readonly avoid: readonly Sides[];
  readonly button: { readonly width: number; readonly height: number };
}): Sides | null {
  const { width, height } = button;
  const { left, right, top, bottom } = target;
  const minX = room.left + EDGE,
    maxX = room.right - EDGE - width;
  const minY = room.top + EDGE,
    maxY = room.bottom - EDGE - height;
  if (minX > maxX || minY > maxY || overlap(room, target) === 0) return null;
  const reads = {
    left,
    right: Math.max(right, left + width),
    top: bottom,
    bottom: bottom + Math.max(height + 2 * GAP, 3 * (bottom - top)),
  };
  const clear = [
    target,
    ...avoid,
    ...text.filter((span) => overlap(span, reads) > 0),
  ];
  let best: Sides | null = null;
  let least = Infinity;
  const tryAt = (x: number, y: number) => {
    const left = Math.max(minX, Math.min(x, maxX));
    const top = Math.max(minY, Math.min(y, maxY));
    const box = { left, top, right: left + width, bottom: top + height };
    if (clear.some((other) => overlap(box, other) > 0)) return;
    const cost = text.reduce((sum, span) => sum + overlap(box, span), 0);
    if (cost < least) {
      best = box;
      least = cost;
    }
  };
  const middle = (top + bottom - height) / 2;
  tryAt(right + GAP, middle);
  for (const y of [bottom + GAP, top - GAP - height]) {
    tryAt(left, y);
    tryAt(right - width, y);
  }
  tryAt(left - GAP - width, middle);
  for (
    let offset = 0;
    offset <= Math.max(bottom - minY, maxY - top) && least > 0;
    offset += EDGE
  ) {
    for (const x of [left, right - width, minX, maxX]) {
      tryAt(x, bottom + GAP + offset);
      tryAt(x, top - GAP - height - offset);
    }
  }
  return best;
}
