import type { GraphColorGroup } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { GroupsTarget } from "./groups.ts";
import { addLiteratureNotesGroup } from "./groups.ts";

const COLOR = { a: 1, rgb: 0xe8622c };
const USER_GROUP = { query: "tag:#paper", color: { a: 1, rgb: 0x00ff00 } };
const LITERATURE_NOTES = { query: '["zotero-key"]', color: COLOR };

function graphWith(groups: GraphColorGroup[]) {
  const setOptions = vi.fn<GroupsTarget["engine"]["setOptions"]>();
  const target: GroupsTarget = {
    engine: { setOptions },
    section: stubService<GroupsTarget["section"]>("GraphColorGroupSection", {
      getColoredQueries: () => groups,
    }),
  };
  return { target, setOptions };
}

describe("addLiteratureNotesGroup", () => {
  it("adds the literature notes group after the groups the user has", () => {
    const { target, setOptions } = graphWith([USER_GROUP]);

    expect(addLiteratureNotesGroup(target, COLOR)).toBe(true);

    expect(setOptions).toHaveBeenCalledExactlyOnceWith({
      colorGroups: [USER_GROUP, LITERATURE_NOTES],
    });
  });

  it("leaves a graph that has the group alone", () => {
    const { target, setOptions } = graphWith([LITERATURE_NOTES]);

    expect(addLiteratureNotesGroup(target, COLOR)).toBe(false);

    expect(setOptions).not.toHaveBeenCalled();
  });
});
