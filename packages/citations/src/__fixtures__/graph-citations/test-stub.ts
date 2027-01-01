import type { GraphColor, GraphData } from "obsidian";
import { vi } from "vitest";

import * as themeColor from "#obsidian/graph-citations/theme-color.ts";

export function themeStates(
  colors: Readonly<Partial<Record<string, GraphColor>>>,
): void {
  vi.spyOn(themeColor, "isDarkTheme").mockReturnValue(false);
  vi.spyOn(themeColor, "readThemeColor").mockImplementation(
    ({ property }) => colors[property] ?? null,
  );
}

export function graphNode(
  type: string,
  color?: GraphColor,
): GraphData["nodes"][string] {
  return { type, ...(color ? { color } : {}) };
}
