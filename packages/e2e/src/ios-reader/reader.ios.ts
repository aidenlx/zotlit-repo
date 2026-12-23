import { expect, it } from "vitest";

import {
  center,
  drag,
  inReader,
  longPress,
  openPdf,
  pinch,
  wordBox,
} from "./ios-reader.ts";

const PDF = "sandve-2013/sandve-2013.pdf";
const TOLERANCE_PX = 2;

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

it("gives the page each touch where the test presses, from its start to its end", async () => {
  await openPdf(PDF);
  const word = center(await wordBox("Ten Simple Rules for", "Simple"));
  const events = await longPress(word);
  const pointsOf = (type: string) =>
    events.flatMap((event) => (event.type === type ? event.points! : []));
  for (const type of ["touchstart", "pointerdown"]) {
    const [point, ...others] = pointsOf(type);
    expect(others).toEqual([]);
    expect(Math.abs(point!.x - word.x)).toBeLessThanOrEqual(TOLERANCE_PX);
    expect(Math.abs(point!.y - word.y)).toBeLessThanOrEqual(TOLERANCE_PX);
  }
  expect(
    [...pointsOf("touchend"), ...pointsOf("touchcancel")].map(({ id }) => id),
  ).toEqual(pointsOf("touchstart").map(({ id }) => id));
});
