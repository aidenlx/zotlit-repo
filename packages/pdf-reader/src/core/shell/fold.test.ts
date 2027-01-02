import { expect, it } from "vitest";

import { Fold, readingDistance } from "./fold.ts";

it("keeps the row folded through a bounce at the last page until the paper moves back up", () => {
  const fold = new Fold();
  fold.touch(0);
  const end = 13_700;
  let top = end - 50;
  const move = (to: number) => {
    const by = readingDistance(top, to, end);
    top = to;
    return fold.scroll(by, 100);
  };
  expect(move(13_804)?.type).toBe("read-down");
  expect(move(end)).toBeNull();
  expect(move(13_806)).toBeNull();
  expect(move(end - 35)).toBeNull();
  expect(move(end - 36)?.type).toBe("read-up");
});

it("reads 28 px down or 36 px up in one direction, once per run", () => {
  const fold = new Fold();
  fold.touch(0);
  expect(fold.scroll(27, 10)).toBeNull();
  expect(fold.scroll(-1, 20)).toBeNull();
  expect(fold.scroll(1, 30)).toBeNull();
  expect(fold.scroll(27, 40)).toEqual({ type: "read-down", touch: true });
  expect(fold.scroll(60, 50)).toBeNull();
  expect(fold.scroll(-35, 60)).toBeNull();
  expect(fold.scroll(-1, 70)).toEqual({ type: "read-up" });
});

it("counts inertia only within 2.5 seconds of a finger move", () => {
  const fold = new Fold();
  expect(fold.scroll(100, 1)).toBeNull();
  fold.touch(10);
  expect(fold.scroll(400, 2510)?.type).toBe("read-down");
  expect(fold.scroll(-60, 2511)).toBeNull();
  fold.touch(2600);
  expect(fold.scroll(401, 2601)).toBeNull();
  expect(fold.scroll(20, 2602)).toBeNull();
});

it.each(["selection", "navigate", "restore"] as const)(
  "%s interrupts a finger run",
  (cause) => {
    const fold = new Fold();
    fold.touch(0);
    fold.scroll(24, 5);
    expect(fold.scroll(6, 6, cause)).toBeNull();
    expect(fold.scroll(50, 7)).toBeNull();
  },
);

it("a wheel or a press on the line ends a finger run", () => {
  const fold = new Fold();
  fold.touch(0);
  fold.scroll(24, 5);
  fold.reset();
  expect(fold.scroll(80, 6)).toBeNull();
  fold.touch(7);
  expect(fold.scroll(5, 8)).toBeNull();
});
