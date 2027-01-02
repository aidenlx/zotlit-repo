import type { PdfRect } from "#/core/types.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";

import type { TextColumn } from "@zotlit/pdf-structure";
import { OPS, Util } from "@zotlit/pdfjs/lib";

import { clampZoom } from "#/core/state/zoom.ts";

export type Side = 0 | 1;
export type Columns = readonly [left: PdfRect, right: PdfRect];
type Group = Pick<TextColumn, "vertical" | "along" | "across"> & {
  readonly lines: readonly Pick<TextColumn["lines"][number], "along">[];
};
type Operators = Awaited<ReturnType<PDFPageProxy["getOperatorList"]>>;
export const MARGIN = 8;

export function columnScale(
  width: number,
  points: number,
  userUnit: number,
): number {
  const columnWidth = Number(points.toFixed(6));
  return clampZoom(width / ((columnWidth + 2 * MARGIN) * userUnit * (96 / 72)));
}

export function columnStep(
  { pageIndex, side }: { pageIndex: number; side: Side | null },
  by: 1 | -1,
  count: number,
) {
  const next: Side = by === 1 ? 0 : 1;
  if (side === next)
    return { pageIndex, side: by === 1 ? (1 as const) : (0 as const) };
  const page = pageIndex + by;
  return page < 0 || page >= count ? null : { pageIndex: page, side: next };
}

const width = ({ along: [l, r] }: Group) => r - l;

export async function readingColumns(
  { view, rotate }: Pick<PDFPageProxy, "view" | "rotate">,
  groups: readonly Group[],
  read: () => Promise<Operators>,
): Promise<Columns | null> {
  if (rotate !== 0 || groups.some((g) => g.vertical)) return null;
  const [x = 0, y = 0, r = 0, t = 0] = view;
  const w = r - x;
  const h = t - y;
  const body = groups.filter(
    ({ across: [low, high] }) => low < t - h * 0.1 && high > y + h * 0.1,
  );
  const pair = body
    .filter((g) => g.lines.length >= 8 && width(g) >= 0.25 * w)
    .sort((a, b) => a.along[0] - b.along[0]);
  if (pair.length !== 2) return null;
  const [left, right] = pair as [Group, Group];
  const gap = right.along[0] - left.along[1];
  const middle = (right.along[0] + left.along[1]) / 2;
  const overlap =
    Math.min(left.across[1], right.across[1]) -
    Math.max(left.across[0], right.across[0]);
  if (
    gap < w * 0.01 ||
    Math.abs(middle - x - w / 2) > w * 0.08 ||
    overlap < h * 0.15 ||
    Math.min(width(left), width(right)) <
      0.8 * Math.max(width(left), width(right))
  )
    return null;
  const boxes = [left, right].map(({ along: [a, b], across: [c, d] }) => [
    a,
    c,
    b,
    d,
  ]) as [Box, Box];
  function include([l, bottom, r, top]: PdfRect) {
    const column = boxes[l < middle ? 0 : 1];
    if (
      l < column[0] - MARGIN ||
      r > column[2] + MARGIN ||
      (l < middle && r > middle)
    )
      return false;
    column[1] = Math.min(column[1], bottom);
    column[3] = Math.max(column[3], top);
    return true;
  }
  for (const group of body) {
    for (const {
      along: [l, r],
    } of group.lines) {
      if (!include([l, group.across[0], r, group.across[1]])) return null;
    }
  }
  return checkPaint(
    await read(),
    (rect) =>
      (rect[2] <= left.along[1] || rect[0] >= right.along[0]) && include(rect),
  )
    ? boxes
    : null;
}

type Box = [number, number, number, number];

function checkPaint(
  { fnArray, argsArray }: Operators,
  fits: (box: PdfRect) => boolean,
): boolean {
  const stack: { matrix: number[]; line: number }[] = [];
  let matrix = [1, 0, 0, 1, 0, 0],
    line = 1;
  function mark(rect: PdfRect) {
    const bounds: Box = [Infinity, Infinity, -Infinity, -Infinity];
    Util.axialAlignedBoundingBox(rect, matrix, bounds);
    return bounds.every(Number.isFinite) && fits(bounds);
  }
  for (const [i, op] of fnArray.entries()) {
    const args = argsArray[i] as unknown[];
    switch (op) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
        stack.push({ matrix, line });
        if (op === OPS.paintFormXObjectBegin && args[0])
          matrix = Util.transform(matrix, args[0]) as number[];
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd: {
        const saved = stack.pop();
        if (!saved) return false;
        ({ matrix, line } = saved);
        break;
      }
      case OPS.transform:
        matrix = Util.transform(matrix, args) as number[];
        break;
      case OPS.setLineWidth:
        line = args[0] as number;
        break;
      case OPS.setGState:
        for (const [name, value] of args[0] as [string, number][])
          if (name === "LW") line = value;
        break;
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintSolidColorImageMask:
        if (!mark([0, 0, 1, 1])) return false;
        break;
      case OPS.constructPath: {
        const [paint, , rect] = args as [number, unknown, PdfRect | null];
        if (paint === OPS.endPath) break;
        if (!rect) return false;
        const grow = [OPS.fill, OPS.eoFill, OPS.rawFillPath].includes(paint)
          ? 0
          : line / 2;
        const [l, b, r, t] = rect;
        if (!mark([l - grow, b - grow, r + grow, t + grow])) return false;
        break;
      }
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.paintImageMaskXObjectGroup:
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintXObject:
      case OPS.shadingFill:
      case OPS.beginAnnotation:
      case OPS.rawFillPath:
        return false;
    }
  }
  return fnArray.length > 0 && stack.length === 0;
}
