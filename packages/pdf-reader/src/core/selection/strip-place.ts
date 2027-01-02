import type { Sides } from "#/core/shell/free-area.ts";

const EDGE = 8;
const GAP = 8;

export interface StripPlace {
  readonly left: number;
  readonly top: number;
  readonly grows: "up" | "down";
}

interface Size {
  readonly width: number;
  readonly height: number;
  readonly heightWithAllColors: number;
}

const middle = ({ left, right }: Sides) => (left + right) / 2;

const clamp = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(value, most));

const grown = ({ left, top, right, bottom }: Sides, by: number): Sides => ({
  left: left - by,
  top: top - by,
  right: right + by,
  bottom: bottom + by,
});

const isClear = (a: Sides, b: Sides) =>
  a.left >= b.right ||
  a.right <= b.left ||
  a.top >= b.bottom ||
  a.bottom <= b.top;

interface Words {
  readonly lines: readonly Sides[];
  readonly free: Sides;
  readonly rail: Sides | null;
  readonly handleReach: number;
  readonly pointer: "finger" | "mouse";
}

const handlesOf = ({
  lines,
  handleReach,
}: Pick<Words, "lines" | "handleReach">): Sides[] => {
  if (handleReach === 0 || lines.length === 0) return [];
  const first = lines[0]!;
  const last = lines.at(-1)!;
  return [
    grown({ ...first, right: first.left }, handleReach),
    grown({ ...last, left: last.right }, handleReach),
  ];
};

const extremesOf = (lines: readonly Sides[]) => ({
  highest: lines.reduce((a, b) => (b.top < a.top ? b : a)),
  lowest: lines.reduce((a, b) => (b.bottom > a.bottom ? b : a)),
});

interface Room {
  readonly width: number;
  readonly height: number;
  readonly paper: Sides;
  readonly taken: readonly Sides[];
}

interface Corner {
  readonly left: number;
  readonly top: number;
}

function clearAt(top: number, middleX: number, room: Room): Corner | null {
  const { width, height, paper, taken } = room;
  if (top < paper.top || top + height > paper.bottom) return null;
  const beside = taken
    .filter((one) => one.top < top + height && one.bottom > top)
    .toSorted((a, b) => a.left - b.left);
  const wanted = middleX - width / 2;
  let nearest: number | null = null;
  let from = paper.left;
  for (const { left, right } of [
    ...beside,
    { left: paper.right, right: paper.right },
  ]) {
    if (left - width >= from) {
      const here = clamp(wanted, from, left - width);
      if (
        nearest === null ||
        Math.abs(here - wanted) < Math.abs(nearest - wanted)
      )
        nearest = here;
    }
    from = Math.max(from, right);
  }
  return nearest === null ? null : { left: nearest, top };
}

const topsThatTouch = ({ height, paper, taken }: Room) => [
  paper.top,
  paper.bottom - height,
  ...taken.flatMap(({ top, bottom }) => [top - height, bottom]),
];

function nearestClear(end: Sides, room: Room): Corner | null {
  const { width, height } = room;
  const tops = new Set([end.bottom - height, ...topsThatTouch(room)]);
  const distance = ({ left, top }: Corner) =>
    Math.hypot(left + width / 2 - end.right, top + height / 2 - end.bottom);
  return [...tops]
    .map((top) => clearAt(top, end.right, room))
    .reduce((a, b) => (a && (!b || distance(a) <= distance(b)) ? a : b), null);
}

export function stripPlace(size: Size, words: Words): StripPlace | null {
  const { free, rail, handleReach, pointer } = words;
  const lines = words.lines.filter((line) => !isClear(line, free));
  const last = lines.at(-1);
  if (!last) return null;
  const { width, height, heightWithAllColors } = size;
  const { highest, lowest } = extremesOf(lines);
  const paper = grown(free, -EDGE);
  const offWords = handlesOf(words);
  if (rail) offWords.push(grown(rail, EDGE));
  const onWords: Room = {
    width,
    height: heightWithAllColors,
    paper,
    taken: offWords,
  };
  const room: Room = {
    ...onWords,
    taken: [...offWords, ...lines.map((line) => grown(line, GAP))],
  };
  const above = {
    top: highest.top - handleReach - GAP - heightWithAllColors,
    x: middle(highest),
    edge: paper.top,
  };
  const below = {
    top: lowest.bottom + handleReach + GAP,
    x: pointer === "mouse" ? last.right : middle(lowest),
    edge: paper.bottom - heightWithAllColors,
  };
  const sides = pointer === "finger" ? [above, below] : [below, above];
  const place = [
    ...sides.map(
      ({ top, x }) =>
        () =>
          clearAt(top, x, room),
    ),
    () => nearestClear(last, room),
    ...sides.map(
      ({ edge, x }) =>
        () =>
          clearAt(edge, x, onWords),
    ),
    () => nearestClear(last, onWords),
  ].reduce<Corner | null>((found, next) => found ?? next(), null) ?? {
    left: paper.left,
    top: paper.top,
  };
  const grows = place.top >= last.bottom ? "down" : "up";
  return {
    left: place.left,
    top: grows === "up" ? place.top + heightWithAllColors - height : place.top,
    grows,
  };
}

export function scrollToUncoverWords(
  lines: readonly Sides[],
  {
    free,
    bar,
    handleReach,
  }: Pick<Words, "free" | "handleReach"> & { readonly bar: Sides },
): number {
  const last = lines.at(-1);
  if (!last) return 0;
  const inSight = [extremesOf(lines).lowest, last].filter(
    ({ top, bottom }) => bottom > free.top && top < bar.bottom,
  );
  return Math.max(
    0,
    ...inSight.map(({ bottom }) => bottom + handleReach + GAP - bar.top),
  );
}
