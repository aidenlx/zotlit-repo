import { describe, expect, it } from "vitest";

import type { WorkbenchPanels } from "./panel-layout.ts";
import { INITIAL_PANELS } from "./panel-layout.ts";
import { panelSizeMenus } from "./panel-menu.ts";

const BOTH: WorkbenchPanels = {
  ...INITIAL_PANELS,
  preview: { ...INITIAL_PANELS.preview, shown: true },
};

const at = (width: number) => ({
  size: { width, height: 800 },
  defaults: INITIAL_PANELS,
});

describe("the panel size menus", () => {
  it("sizes the panel of the entry the reader picks", () => {
    const size = at(1600);
    const [preview] = panelSizeMenus(BOTH, size);
    const wider = preview!.items[0]!.apply(BOTH);
    expect(wider.preview.width).toBe(464);
    const [again] = panelSizeMenus(wider, size);
    expect(again!.items[2]!.disabled).toBe(false);
    expect(again!.items[2]!.apply(wider).preview.width).toBe(400);
  });
});
