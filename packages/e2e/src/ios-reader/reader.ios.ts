import { expect, it } from "vitest";

import type { Point } from "./ios-reader.ts";
import {
  center,
  doubleTap,
  drag,
  inReader,
  longPress,
  longPressDrag,
  openPdf,
  pinch,
  tap,
  wordBox,
} from "./ios-reader.ts";

const PDF = "sandve-2013/sandve-2013.pdf";
const TOLERANCE_PX = 2;

function expectNear(actual: Point, wanted: Point): void {
  expect(Math.abs(actual.x - wanted.x)).toBeLessThanOrEqual(TOLERANCE_PX);
  expect(Math.abs(actual.y - wanted.y)).toBeLessThanOrEqual(TOLERANCE_PX);
}

const place = () =>
  inReader(({ reader }) => {
    const { pageIndex, scale } = reader.state.get();
    return { pageIndex, scale, top: reader.container.scrollTop };
  }, undefined);

it("shows a PDF, scrolls it with a drag and enlarges it with a pinch", async () => {
  await openPdf(PDF);
  const title = await wordBox("Ten Simple Rules for Reproducible");
  const start = await place();
  expect(start).toMatchObject({ pageIndex: 0, top: 0 });

  const from = { x: title.x + 20, y: title.y + 400 };
  await drag(from, { x: from.x, y: from.y - 300 });
  const scrolled = await place();
  expect(scrolled.top).toBeGreaterThan(200);

  await pinch(3);
  await expect
    .poll(async () => (await place()).scale)
    .toBeGreaterThan(start.scale * 1.2);
});

it.each([
  { name: "a tap", act: tap, touches: 1 },
  { name: "a double tap", act: doubleTap, touches: 2 },
  { name: "a long press", act: (at: Point) => longPress(at), touches: 1 },
  { name: "a drag", act: drag, touches: 1, moves: true },
  {
    name: "a long press and drag",
    act: longPressDrag,
    touches: 1,
    moves: true,
  },
])(
  "gives the page the touches of $name where the test asks for them",
  async ({ act, touches, moves }) => {
    await openPdf(PDF);
    const from = center(await wordBox("Ten Simple Rules for", "Simple"));
    const to = moves ? { x: from.x + 100, y: from.y + 60 } : from;
    const events = await act(from, to);

    const pointsOf = (type: string) =>
      events.flatMap((event) => (event.type === type ? event.points! : []));
    const starts = pointsOf("touchstart");
    const ends = pointsOf("touchend");
    expect(starts).toHaveLength(touches);
    expect(ends.map(({ id }) => id)).toEqual(starts.map(({ id }) => id));
    for (const start of starts) expectNear(start, from);
    for (const end of ends) expectNear(end, to);
  },
);
