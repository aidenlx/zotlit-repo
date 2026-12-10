import type { Workspace } from "obsidian";
import { describe, expect, it } from "vitest";

import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { ItemActions } from "./item-actions.ts";
import { rowMenu } from "./row-menu.ts";

const titlesOf = ({
  noted,
  canCreate,
}: {
  noted: boolean;
  canCreate: boolean;
}) => {
  rowMenu(
    {
      actions: stubService<ItemActions>("ItemActions", {}),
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
  return Menu.instances.at(-1)!.items.map(({ title }) => title);
};

describe("rowMenu", () => {
  it("offers to write the note of a paper with none where the host creates notes", () => {
    expect(titlesOf({ noted: false, canCreate: true })).toContain(
      m.library_view_menu_write_note(),
    );
  });

  it("offers no note action for a paper with no note where the host creates none", () => {
    expect(titlesOf({ noted: false, canCreate: false })).toEqual([
      m.library_view_menu_insert_citation(),
      m.graph_citations_menu_copy_citekey(),
      m.library_view_menu_show_in_zotero(),
    ]);
  });

  it("opens an existing note on each host", () => {
    for (const canCreate of [true, false])
      expect(titlesOf({ noted: true, canCreate })).toContain(
        m.library_view_menu_open_note(),
      );
  });
});
