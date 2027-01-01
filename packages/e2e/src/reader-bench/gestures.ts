export type Point = readonly [x: number, y: number];
export type Box = readonly [
  left: number,
  top: number,
  right: number,
  bottom: number,
];
export type Span = readonly [from: number, to: number];
export interface Pane {
  readonly box: Box;
  readonly paddingBottom: number;
  readonly windowHeight: number;
}
export type Finger = readonly (readonly [ms: number, x: number, y: number])[];

export const PINCH_RATIO = 3.3;
export const PINCH_MS = 600;
const LONGEST_PINCH = 600;
const PRESS_MS = 40;
const LIFT_MS = 20;
const STROKE_EVERY_MS = 330;
const STROKE_MS = 78;
const STROKE_SHARE = 0.45;
const EDGE = { page: 20, systemZone: 50 };

export const touchableArea = ({
  box: [left, top, right, bottom],
  paddingBottom,
  windowHeight,
}: Pane): Box => [
  left,
  top + EDGE.page,
  right,
  Math.min(bottom - paddingBottom - EDGE.page, windowHeight - EDGE.systemZone),
];

export const centerOf = ([left, top, right, bottom]: Box): Point => [
  (left + right) / 2,
  (top + bottom) / 2,
];

export function pinchSpan([, top, , bottom]: Box): {
  readonly near: number;
  readonly far: number;
} {
  const far = Math.min(bottom - top, LONGEST_PINCH);
  return { near: far / PINCH_RATIO, far };
}

export function pinchFingers(
  [x, y]: Point,
  [from, to]: Span,
  { start = 0, ms = PINCH_MS }: { start?: number; ms?: number } = {},
): [Finger, Finger] {
  const finger = (side: 1 | -1): Finger => [
    [start, x, y + (side * from) / 2],
    [start + PRESS_MS, x, y + (side * from) / 2],
    [start + PRESS_MS + ms, x, y + (side * to) / 2],
    [start + PRESS_MS + ms + LIFT_MS, x, y + (side * to) / 2],
  ];
  return [finger(-1), finger(1)];
}

export const flickFingers = (
  [x, y]: Point,
  height: number,
  { strokes, way }: { strokes: number; way: 1 | -1 },
): Finger[] =>
  Array.from({ length: strokes }, (_, index): Finger => {
    const at = index * STROKE_EVERY_MS;
    const from = y + way * height * STROKE_SHARE;
    const to = y - way * height * STROKE_SHARE;
    return [
      [at, x, from],
      [at + 12, x, from],
      [at + 12 + STROKE_MS, x, to],
      [at + 13 + STROKE_MS, x, to],
    ];
  });

export const flickThenPinch = (
  at: Point,
  height: number,
  { near, far }: { near: number; far: number },
): Finger[] => [
  ...flickFingers(at, height, { strokes: 1, way: 1 }),
  ...pinchFingers(at, [near, far], { start: 13 + STROKE_MS + 150, ms: 500 }),
];

export async function touchPage(
  fingers: readonly Finger[],
  {
    coversAt,
    send,
  }: {
    coversAt: (points: readonly Point[]) => Promise<readonly (string | null)[]>;
    send: () => Promise<void>;
  },
): Promise<void> {
  const points = fingers.flatMap((finger) =>
    [finger[0]!, finger.at(-1)!].map(([, x, y]): Point => [x, y]),
  );
  const covers = await coversAt(points);
  for (const [index, cover] of covers.entries())
    if (cover !== null)
      throw new Error(
        `a finger at ${points[index]!.map(Math.round).join(", ")} is not on the page but on ${cover}: nothing was sent to the screen`,
      );
  await send();
}
