import { describe, expect, it } from "vitest";

import { ANNOTATION_COLORS } from "@zotlit/plugin-kernel/annotation-colors.ts";

import { BAR_CONTRAST, contrast, hexRgb, lightThemeBar } from "./bar-color.ts";

const SIDE_PANE = hexRgb("#f6f6f6")!;
const MAIN_PANE = hexRgb("#ffffff")!;

describe("lightThemeBar", () => {
  it("draws each Zotero color dark enough to stand 3:1 against both light panes, and no darker", () => {
    for (const color of ANNOTATION_COLORS) {
      const bar = hexRgb(lightThemeBar(color)!)!;
      expect(contrast(bar, SIDE_PANE), color).toBeGreaterThanOrEqual(
        BAR_CONTRAST,
      );
      expect(contrast(bar, MAIN_PANE), color).toBeGreaterThanOrEqual(
        BAR_CONTRAST,
      );
      const lighter = bar.map((channel, at) =>
        Math.min(channel + 3, hexRgb(color)![at]!),
      ) as [number, number, number];
      expect(contrast(lighter, SIDE_PANE), color).toBeLessThan(BAR_CONTRAST);
    }
  });

  it("keeps about two thirds of Zotero's yellow, the lightest color, and keeps a color that already stands out", () => {
    expect(lightThemeBar("#ffd400")).toBe("#a88c00");
    expect(lightThemeBar("#123456")).toBe("#123456");
    expect(lightThemeBar("yellow")).toBeNull();
  });
});
