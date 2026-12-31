import type { Box, Point } from "./safe-polygon.ts";

export function linesOf(boxes: Iterable<Box>): Box[] {
  return [...Map.groupBy(boxes, ({ top }) => top).values()].map((line) => ({
    left: Math.min(...line.map(({ left }) => left)),
    right: Math.max(...line.map(({ right }) => right)),
    top: line[0]!.top,
    bottom: line[0]!.bottom,
  }));
}

export function nearestLine(lines: readonly Box[], { x, y }: Point): number {
  const distances = lines.map(({ left, right, top, bottom }) =>
    Math.hypot(
      Math.max(left - x, 0, x - right),
      Math.max(top - y, 0, y - bottom),
    ),
  );
  return distances.indexOf(Math.min(...distances));
}
