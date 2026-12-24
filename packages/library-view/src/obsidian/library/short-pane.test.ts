import { describe, expect, it } from "vitest";

import type { PaneSize } from "./short-pane.ts";
import { SHORT_PANE, sizeWithoutKeyboard } from "./short-pane.ts";

function shortAfter(...sizes: PaneSize[]): boolean {
  const settled = sizes.reduce<PaneSize | undefined>(
    sizeWithoutKeyboard,
    undefined,
  );
  return settled!.height < SHORT_PANE;
}

const upright = { width: 590, height: 700 };
const onItsSide = { width: 869, height: 207 };

describe("sizeWithoutKeyboard", () => {
  it("follows a pane that turns to its side and back", () => {
    expect(shortAfter(upright, onItsSide)).toBe(true);
    expect(shortAfter(upright, onItsSide, upright)).toBe(false);
  });

  it("keeps the size of a pane that the on-screen keyboard makes lower", () => {
    const typing = { width: 590, height: 320 };
    expect(shortAfter(upright, typing)).toBe(false);
    expect(shortAfter(upright, typing, { width: 590, height: 360 })).toBe(
      false,
    );
  });

  it("corrects a size taken with the keyboard open when the keyboard closes", () => {
    expect(shortAfter({ width: 590, height: 320 }, upright)).toBe(false);
  });
});
