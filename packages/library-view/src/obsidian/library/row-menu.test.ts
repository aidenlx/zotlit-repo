import type { Workspace } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { PaperMenuItem } from "@zotlit/query-views/obsidian/search-view/paper-menu.ts";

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
  "Other plugins add their entries to the row menu through zotlit:item-menu, by this event name, these section ids and these payload keys. A change breaks their entries: keep this shape, or raise a new event beside it.";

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

  it("opens the place of a match in place of the start of the PDF, and copies the link of the match", () => {
    const openPdf = vi.fn();
    const copyLink = vi.fn();
    const open = vi.fn();
    const link = "zotero://open-pdf/library/items/PDFA2345?page=7";
    const pick = (hit: PaperMenuItem["hit"]) => {
      rowMenu(
        {
          actions: stubService<ItemActions>("ItemActions", {
            openPdf,
            copyLink,
            copyCitationKey: () => {},
          }),
          literatureNotes: { canCreate: false, find: () => null },
          workspace: stubService<Pick<Workspace, "trigger">>("Workspace", {
            trigger: () => {},
          }),
        },
        { indexedKey: "ABCD2345", pdf: true, hit },
      );
      for (const item of Menu.instances.at(-1)!.items)
        if (item.section === "open" || item.section === "clipboard")
          item.click();
    };
    pick({ open, link, isWithoutFile: false });
    expect(open.mock.calls).toEqual([[false], ["split"]]);
    expect(copyLink.mock.calls).toEqual([[link]]);
    expect(openPdf).not.toHaveBeenCalled();
    pick({ open: null, link: null, isWithoutFile: false });
    expect(openPdf.mock.calls).toEqual([
      ["ABCD2345", false],
      ["ABCD2345", "split"],
    ]);
    expect(copyLink).toHaveBeenCalledTimes(1);
    open.mockClear();
    pick({ open, link, isWithoutFile: true });
    expect(open.mock.calls, "a passage view has no pane to open in").toEqual([
      [false],
    ]);
    expect(copyLink).toHaveBeenCalledTimes(2);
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
