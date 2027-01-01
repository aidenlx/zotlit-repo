import { TEXT_MARKUP } from "#/core/annotations/annotations.ts";

type Box = readonly [left: number, top: number, right: number, bottom: number];

const MARKS = Array.from(
  TEXT_MARKUP,
  (subtype) => `.${subtype.toLowerCase()}Annotation`,
).join(", ");

/** In percent of the page, as pdf.js places a section. */
function sectionBox({ style }: HTMLElement): Box {
  const [left, top, width, height] = [
    style.left,
    style.top,
    style.width,
    style.height,
  ].map(Number.parseFloat) as [number, number, number, number];
  return [left, top, left + width, top + height];
}

function markBoxes(mark: HTMLElement): Box[] {
  const [left, top, right, bottom] = sectionBox(mark);
  const quads = [...mark.querySelectorAll("clipPath > rect")].map((quad) => {
    const [x, y, width, height] = ["x", "y", "width", "height"].map((name) =>
      Number(quad.getAttribute(name)),
    ) as [number, number, number, number];
    return [
      left + x * (right - left),
      top + y * (bottom - top),
      left + (x + width) * (right - left),
      top + (y + height) * (bottom - top),
    ] as const;
  });
  return quads.length > 0 ? quads : [[left, top, right, bottom]];
}

function without(box: Box, hole: Box): Box[] {
  const [left, top, right, bottom] = box;
  const [holeLeft, holeTop, holeRight, holeBottom] = [
    Math.max(left, hole[0]),
    Math.max(top, hole[1]),
    Math.min(right, hole[2]),
    Math.min(bottom, hole[3]),
  ];
  if (holeLeft >= holeRight || holeTop >= holeBottom) return [box];
  const around: Box[] = [
    [left, top, right, holeTop],
    [left, holeBottom, right, bottom],
    [left, holeTop, holeLeft, holeBottom],
    [holeRight, holeTop, right, holeBottom],
  ];
  return around.filter(([x1, y1, x2, y2]) => x1 < x2 && y1 < y2);
}

function polygonOfParts(parts: readonly Box[], box: Box): string {
  const [left, top, right, bottom] = box;
  const at = (x: number, y: number) =>
    `${(100 * (x - left)) / (right - left)}% ${(100 * (y - top)) / (bottom - top)}%`;
  const corner = at(left, top);
  const points = parts.flatMap(([x1, y1, x2, y2]) => [
    at(x1, y1),
    at(x2, y1),
    at(x2, y2),
    at(x1, y2),
    at(x1, y1),
    corner,
  ]);
  return `polygon(${[corner, ...points].join(", ")})`;
}

const handled = new WeakSet<HTMLElement>();

/** Handles each link once: pdf.js keeps the element when it draws the page again, and the clip is in percent. */
export function clipLinksUnderMarks(page: HTMLElement): void {
  const links = [
    ...page.querySelectorAll<HTMLElement>(
      ".annotationLayer > .linkAnnotation > a",
    ),
  ].filter((link) => !handled.has(link));
  if (links.length === 0) return;
  const holes = [
    ...page.querySelectorAll<HTMLElement>(`.annotationLayer > :is(${MARKS})`),
  ].flatMap(markBoxes);
  for (const link of links) {
    handled.add(link);
    const box = sectionBox(link.parentElement!);
    const open = holes.reduce<Box[]>(
      (parts, hole) => parts.flatMap((part) => without(part, hole)),
      [box],
    );
    if (open.length === 1 && open[0] === box) continue;
    link.style.clipPath = polygonOfParts(open, box);
  }
}
