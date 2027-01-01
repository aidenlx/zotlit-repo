import type { Destination, PageView } from "#/core/viewer/viewer.ts";

type Part = number | "edge";

export type Anchor =
  | PagePoint
  | {
      readonly kind: "target";
      readonly pageIndex: number;
      readonly corners: readonly (readonly [x: Part, y: Part])[];
    }
  | {
      readonly kind: "unloaded";
      readonly pageIndex: number;
      readonly leftShare: number;
      readonly topShare: number;
    };

/** `left` and `top` are coordinates of the PDF, as in `ReaderPlace`. */
export interface PagePoint {
  readonly kind: "point";
  readonly pageIndex: number;
  readonly left: number;
  readonly top: number;
}

/** Until pdf.js loads a page, its sheet has the size and the rotation of page 1. */
export interface Sheet {
  readonly viewport: Pick<
    PageView["viewport"],
    | "width"
    | "height"
    | "rotation"
    | "convertToViewportPoint"
    | "convertToPdfPoint"
  >;
  readonly loaded: boolean;
}

export interface Offset {
  readonly left: number;
  readonly top: number;
}

function cornersOf(
  fit: unknown,
  [a = "edge", b = "edge", c = "edge", d = "edge"]: readonly Part[],
): readonly (readonly [Part, Part])[] | null {
  switch (fit) {
    case "XYZ":
      return [[a, b]];
    case "Fit":
    case "FitB":
      return [["edge", "edge"]];
    case "FitH":
    case "FitBH":
      return [["edge", a !== "edge" && a < 0 ? "edge" : a]];
    case "FitV":
    case "FitBV":
      return [[a, "edge"]];
    case "FitR":
      return [
        [a, b],
        [c, d],
      ];
    default:
      return null;
  }
}

export function targetOf(
  pageIndex: number,
  destination: Destination,
): Anchor | null {
  const [, fit, ...parts] = destination;
  const corners = cornersOf(
    (fit as { readonly name?: unknown } | undefined)?.name,
    parts.map((part) => (typeof part === "number" ? part : "edge")),
  );
  return corners && { kind: "target", pageIndex, corners };
}

function cornerOffset(
  [x, y]: readonly [Part, Part],
  { viewport }: Sheet,
): Offset {
  const [left = 0, top = 0] = viewport.convertToViewportPoint(
    x === "edge" ? 0 : x,
    y === "edge" ? 0 : y,
  ) as number[];
  const isQuarterTurn = viewport.rotation % 180 !== 0;
  const [across, down] = isQuarterTurn ? [y, x] : [x, y];
  return { left: across === "edge" ? 0 : left, top: down === "edge" ? 0 : top };
}

export function inside(value: number, size: number): number {
  return Math.min(Math.max(value, 0), size - 1);
}

export function offsetIn(anchor: Anchor, sheet: Sheet): Offset {
  const { width, height } = sheet.viewport;
  if (anchor.kind === "unloaded")
    return { left: anchor.leftShare * width, top: anchor.topShare * height };
  const corners =
    anchor.kind === "point"
      ? [[anchor.left, anchor.top] as const]
      : anchor.corners;
  const offsets = corners.map((corner) => cornerOffset(corner, sheet));
  const left = Math.min(...offsets.map((offset) => offset.left));
  const top = Math.min(...offsets.map((offset) => offset.top));
  const staysOnSheet = anchor.kind === "target" || !sheet.loaded;
  return staysOnSheet
    ? { left: inside(left, width), top: inside(top, height) }
    : { left, top };
}

export function pointAt(
  pageIndex: number,
  { viewport }: Sheet,
  offset: Offset,
): PagePoint {
  const [left = 0, top = 0] = viewport.convertToPdfPoint(
    offset.left,
    offset.top,
  ) as number[];
  return { kind: "point", pageIndex, left, top };
}

export function anchorAt(
  pageIndex: number,
  sheet: Sheet,
  offset: Offset,
): Anchor {
  if (sheet.loaded) return pointAt(pageIndex, sheet, offset);
  const { width, height } = sheet.viewport;
  return {
    kind: "unloaded",
    pageIndex,
    leftShare: offset.left / width,
    topShare: offset.top / height,
  };
}
