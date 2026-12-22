import { describe, expect, it, vi } from "vitest";

import { menuEvent, raiseMenu } from "./menu-events.ts";

import { Menu } from "#__mocks__/obsidian.ts";

declare module "./menu-events.ts" {
  interface ZotLitMenuEvents {
    "zotlit:test-works-menu": { works: readonly string[] };
  }
}

const worksMenu = menuEvent("zotlit:test-works-menu", ["open", ""]);

describe("raiseMenu", () => {
  it("registers the menu's sections before its listeners run", () => {
    const menu = new Menu();
    const sectionsSeen: string[][] = [];
    const trigger = vi.fn(() => sectionsSeen.push([...menu.sections]));

    raiseMenu(menu as never, {
      workspace: { trigger },
      event: worksMenu,
      info: { works: [] },
    });

    expect(sectionsSeen).toStrictEqual([["open", ""]]);
    expect(trigger).toHaveBeenCalledExactlyOnceWith(
      "zotlit:test-works-menu",
      menu,
      { works: [] },
    );
  });
});
