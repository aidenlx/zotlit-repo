import type { Box, Point } from "./safe-polygon.ts";

export function linesOf(boxes: Iterable<Box>): Box[] {
  return [...boxes];
}

export function nearestLine(_lines: readonly Box[], _pointer: Point): number {
  return 0;
}
