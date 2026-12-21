import type { Workspace } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { ItemActions } from "./item-actions.ts";
import { rowMenu } from "./row-menu.ts";

const noteAction = ({
  noted,
  canCreate,
}: {
  noted: boolean;
  canCreate: boolean;
}) => {
  const openNote = vi.fn();
  rowMenu(
    {
      actions: stubService<ItemActions>("ItemActions", { openNote }),
      literatureNotes: {
        canCreate,
        find: () => (noted ? { path: "Papers/Doe.md", basename: "Doe" } : null),
      },
      workspace: stubService<Pick<Workspace, "trigger">>("Workspace", {
        trigger: () => {},
      }),
    },
    { indexedKey: "ABCD2345", pdf: false },
  );
  const menu = Menu.instances.at(-1)!;
  for (const item of menu.items.filter(({ section }) => section === "open"))
    item.click();
  return openNote.mock.calls;
};

const ITEM_MENU_CONTRACT =
  "Other plugins add their entries to the row menu through zotlit:item-menu, by this event name, these section ids and these payload keys (ADR 0074). A change breaks their entries: keep this shape, or raise a new event beside it.";

const raisedEvents = () => {
  const raised: { name: string; sections: string[]; info: unknown }[] = [];
  rowMenu(
    {
      actions: stubService<ItemActions>("ItemActions", {}),
      literatureNotes: { canCreate: true, find: () => null },
      workspace: stubService<Pick<Workspace, "trigger">>("Workspace", {
        trigger: (name: string, menu: Menu, info: unknown) => {
          raised.push({ name, sections: [...menu.sections], info });
        },
      }),
    },
    { indexedKey: "ABCD2345", pdf: true },
  );
  return raised;
};

describe("rowMenu", () => {
  it("raises zotlit:item-menu in the shape that other plugins depend on", () => {
    expect(raisedEvents(), ITEM_MENU_CONTRACT).toEqual([
      {
        name: "zotlit:item-menu",
        sections: ["open", "insert", "clipboard", "zotero", ""],
        info: { source: "library-view", indexedKey: "ABCD2345" },
      },
    ]);
  });

  it("opens or creates a note only when the host can provide it", () => {
    expect(noteAction({ noted: false, canCreate: false })).toEqual([]);
    expect(noteAction({ noted: false, canCreate: true })).toEqual([
      ["ABCD2345", false],
    ]);
    for (const canCreate of [true, false]) {
      expect(noteAction({ noted: true, canCreate })).toEqual([
        ["ABCD2345", false],
      ]);
    }
  });
});
