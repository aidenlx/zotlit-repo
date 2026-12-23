import type { Rect } from "#chars.ts";

import type { GraphicBox } from "@zotlit/db/pdf-record";

import type { PdfOperators } from "./source.ts";

/** The operator numbers of pdf.js. This module does not import pdf.js; its test compares them. */
export const OPERATORS = {
  save: 10,
  restore: 11,
  transform: 12,
  endPath: 28,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  paintImageMaskXObject: 83,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintSolidColorImageMask: 90,
  constructPath: 91,
} as const;

/** The largest boxes of a page that the record keeps. */
export const KEPT_BOXES = 80;

/** Two pieces of a rule with a smaller gap, in points, are one rule. */
const RULE_GAP = 2;
/** A drawing below this height or width, in points, is a rule. */
const RULE_THICKNESS = 2;

type Matrix = readonly [number, number, number, number, number, number];

const multiply = (m: Matrix, n: ArrayLike<number>): Matrix => [
  m[0] * n[0]! + m[2] * n[1]!,
  m[1] * n[0]! + m[3] * n[1]!,
  m[0] * n[2]! + m[2] * n[3]!,
  m[1] * n[2]! + m[3] * n[3]!,
  m[0] * n[4]! + m[2] * n[5]! + m[4],
  m[1] * n[4]! + m[3] * n[5]! + m[5],
];

/** The addition turns -0 into 0. */
const point = (value: number): number => Math.round(value) + 0;

function boxOf(
  m: Matrix,
  [x1, y1, x2, y2]: ArrayLike<number> & Iterable<number>,
): Rect {
  const corners = [
    [x1!, y1!],
    [x2!, y1!],
    [x1!, y2!],
    [x2!, y2!],
  ] as const;
  const xs = corners.map(([x, y]) => m[0] * x + m[2] * y + m[4]);
  const ys = corners.map(([x, y]) => m[1] * x + m[3] * y + m[5]);
  return [
    point(Math.min(...xs)),
    point(Math.min(...ys)),
    point(Math.max(...xs)),
    point(Math.max(...ys)),
  ];
}

const UNIT_SQUARE = [0, 0, 1, 1];

function paintedBoxes({ fnArray, argsArray }: PdfOperators): GraphicBox[] {
  const boxes: GraphicBox[] = [];
  const saved: Matrix[] = [];
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  for (const [at, operator] of fnArray.entries()) {
    switch (operator) {
      case OPERATORS.save:
        saved.push(matrix);
        break;
      case OPERATORS.restore:
      case OPERATORS.paintFormXObjectEnd:
        matrix = saved.pop() ?? matrix;
        break;
      case OPERATORS.transform:
        matrix = multiply(matrix, argsArray[at] as number[]);
        break;
      case OPERATORS.paintFormXObjectBegin: {
        const [form] = argsArray[at] as [ArrayLike<number> | null];
        saved.push(matrix);
        if (form) matrix = multiply(matrix, form);
        break;
      }
      case OPERATORS.paintImageMaskXObject:
      case OPERATORS.paintImageXObject:
      case OPERATORS.paintInlineImageXObject:
      case OPERATORS.paintSolidColorImageMask:
        boxes.push({ type: "i", box: boxOf(matrix, UNIT_SQUARE) });
        break;
      case OPERATORS.constructPath: {
        const [paint, , bounds] = argsArray[at] as [
          number,
          unknown,
          Float32Array | null,
        ];
        // A path that only clips has the operator endPath and paints nothing.
        if (paint !== OPERATORS.endPath && bounds && Number.isFinite(bounds[0]))
          boxes.push({ type: "d", box: boxOf(matrix, bounds) });
        break;
      }
    }
  }
  return boxes;
}

const withoutCopies = (boxes: readonly GraphicBox[]): GraphicBox[] => [
  ...new Map(
    boxes.map((entry) => [`${entry.type}${entry.box.join()}`, entry]),
  ).values(),
];

const width = ({ box }: GraphicBox): number => box[2] - box[0];
const height = ({ box }: GraphicBox): number => box[3] - box[1];

/** `along` is the axis of the rule: 0 for x and 1 for y. */
function joinPieces(pieces: readonly GraphicBox[], along: 0 | 1): GraphicBox[] {
  const joined: GraphicBox[] = [];
  let end = 0;
  for (const piece of pieces.toSorted((a, b) => a.box[along] - b.box[along])) {
    const last = joined.at(-1);
    const pieceEnd = piece.box[along === 0 ? 2 : 3];
    if (!last || piece.box[along] > end + RULE_GAP) {
      joined.push(piece);
      end = pieceEnd;
      continue;
    }
    end = Math.max(end, pieceEnd);
    const [x1, y1, x2, y2] = last.box;
    joined[joined.length - 1] = {
      type: "d",
      box: along === 0 ? [x1, y1, end, y2] : [x1, y1, x2, end],
    };
  }
  return joined;
}

function joinRules(boxes: readonly GraphicBox[]): GraphicBox[] {
  const {
    horizontal = [],
    vertical = [],
    other = [],
  } = Object.groupBy(boxes, (entry) => {
    if (entry.type === "i") return "other";
    const thin = height(entry) < RULE_THICKNESS;
    const narrow = width(entry) < RULE_THICKNESS;
    return thin === narrow ? "other" : thin ? "horizontal" : "vertical";
  });
  const rules = (pieces: readonly GraphicBox[], along: 0 | 1): GraphicBox[] => {
    const across = along === 0 ? 1 : 0;
    return Map.groupBy(pieces, ({ box }) =>
      Math.round((box[across] + box[across === 1 ? 3 : 2]) / 2),
    )
      .values()
      .flatMap((sameRule) => joinPieces(sameRule, along))
      .toArray();
  };
  return [...other, ...rules(horizontal, 0), ...rules(vertical, 1)];
}

export function graphicBoxes(operators: PdfOperators): GraphicBox[] {
  const boxes = withoutCopies(paintedBoxes(operators));
  return withoutCopies(joinRules(boxes))
    .toSorted(
      (a, b) => Math.max(width(b), height(b)) - Math.max(width(a), height(a)),
    )
    .slice(0, KEPT_BOXES);
}
