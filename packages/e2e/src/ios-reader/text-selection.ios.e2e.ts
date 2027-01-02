import { expect, it } from "vitest";

import type { Box, Point } from "./ios-reader.ts";
import {
  center,
  drag,
  inReader,
  longPress,
  longPressDrag,
  openPdf,
  tap,
  wordBox,
} from "./ios-reader.ts";

const PDF = "sandve-2013/sandve-2013.pdf";

interface Handle {
  readonly grip: Point;
  readonly end: Point;
}

const selection = () =>
  inReader(({ reader }) => {
    const parts = (name: string) =>
      Array.from(
        reader.root.querySelectorAll(`[data-zpr-part="${name}"]`),
        (part) => {
          const { x, y, width, height } = part.getBoundingClientRect();
          return { x, y, width, height };
        },
      );
    const selected = reader.textSelection.get();
    if (selected === "adjusting") throw new Error("A drag did not end");
    return {
      text: selected?.text ?? null,
      pages: selected?.pages.map(({ pageIndex }) => pageIndex) ?? [],
      marks: parts("selection-mark"),
      native: String(getSelection()),
      grips: parts("selection-handle"),
      stems: parts("selection-stem"),
    };
  }, undefined);

async function handles(): Promise<{ start: Handle; end: Handle }> {
  const { grips, stems } = await selection();
  const [start, end] = grips.map((grip, index) => ({
    grip: center(grip),
    end: center(stems[index]!),
  }));
  return { start: start!, end: end! };
}

async function moveEnd(side: "start" | "end", to: Point): Promise<void> {
  const { [side]: handle } = await handles();
  await drag(
    handle.grip,
    {
      x: handle.grip.x + to.x - handle.end.x,
      y: handle.grip.y + to.y - handle.end.y,
    },
    200,
  );
}

const leftOf = (box: Box): Point => ({ x: box.x + 1, y: center(box).y });
const rightOf = (box: Box): Point => ({
  x: box.x + box.width - 1,
  y: center(box).y,
});

/** The text layer has a substitute font, so its words are not as wide as the printed ones. */
function expectOver(mark: Box | undefined, from: Box, to: Box): void {
  const tolerance = from.height / 3;
  expect(Math.abs(mark!.x - from.x)).toBeLessThan(tolerance);
  expect(Math.abs(mark!.x + mark!.width - (to.x + to.width))).toBeLessThan(
    tolerance,
  );
  const { y } = center(from);
  expect(mark!.y).toBeLessThan(y);
  expect(mark!.y + mark!.height).toBeGreaterThan(y);
}

it("slides a long press to another sentence and shortens it by a word", async () => {
  await openPdf(PDF);
  const first = await wordBox("Replication is the cornerstone", "cornerstone");
  const title = "Ten Simple Rules for Reproducible Computational";
  await longPressDrag(center(first), center(await wordBox(title, "Rules")));
  expect((await selection()).text).toBe(`${title} Research`);
  await moveEnd("end", center(await wordBox(title, "Computational")));
  expect((await selection()).text).toBe(title);
});

it("selects a word with a long press, moves both ends with the handles, goes on to the next page, replaces the selection, copies it and clears it with a tap", async () => {
  await openPdf(PDF);
  await inReader(
    ({ host }) => host.storage.set("hold-unit", "word"),
    undefined,
  );
  const title = "Ten Simple Rules for Reproducible Computational";
  const word = (name: string) => wordBox(title, name);

  const rules = await word("Rules");
  await longPress(center(rules));
  const pressed = await selection();
  expect(pressed).toMatchObject({ text: "Rules", native: "" });
  expectOver(pressed.marks[0], rules, rules);

  await moveEnd("end", rightOf(await word("Reproducible")));
  await moveEnd("start", leftOf(await word("Simple")));
  const moved = await selection();
  expect(moved.text).toBe("Simple Rules for Reproducible");
  expect(moved.marks).toHaveLength(1);
  expectOver(moved.marks[0], await word("Simple"), await word("Reproducible"));

  const ten = await word("Ten");
  await longPress(center(ten));
  const replaced = await selection();
  expect(replaced).toMatchObject({ text: "Ten", native: "" });
  expectOver(replaced.marks[0], ten, ten);

  await inReader(async ({ reader }) => {
    const next = reader.pageAt(1)!.div;
    reader.container.scrollTop = next.offsetTop - 300;
    await reader.whenRendered(1);
    await reader.settled();
  }, undefined);
  const last = await inReader(({ reader }) => {
    const area = reader.container.getBoundingClientRect();
    const spans = reader.pageAt(0)!.textLayer!.querySelectorAll("span");
    const boxes = Array.from(spans, (span) => ({
      box: span.getBoundingClientRect(),
      text: span.textContent,
    })).filter(({ box, text }) => box.top > area.top + 60 && text.length > 30);
    const { box } = boxes.at(-1)!;
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  }, undefined);
  await longPress(center(last));
  expect((await selection()).pages).toEqual([0]);
  const nextLine = await inReader(({ reader }) => {
    const span = Array.from(
      reader.pageAt(1)!.textLayer!.querySelectorAll("span"),
    ).find(({ textContent }) => textContent.length > 30)!;
    const { x, y, width, height } = span.getBoundingClientRect();
    return { x, y, width, height };
  }, undefined);
  await moveEnd("end", center(nextLine));
  expect((await selection()).pages).toEqual([0, 1]);

  const copy = await inReader(({ reader }) => {
    const button = reader.root.querySelector(
      '[data-zpr-part="selection-copy"]',
    )!;
    const { x, y, width, height } = button.getBoundingClientRect();
    return { x, y, width, height };
  }, undefined);
  const { text } = await selection();
  await tap(center(copy));
  const copied = await inReader(({ copied }) => copied, undefined);
  expect(copied).toEqual([text]);
  expect(await selection()).toMatchObject({ text: null, marks: [] });

  await longPress(center(last));
  expect((await selection()).text).not.toBeNull();
  await tap(center(nextLine));
  expect(await selection()).toMatchObject({ text: null, marks: [] });
});
