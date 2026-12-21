import type { Command } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { makeAnnotViewModel } from "@zotlit/annotations/obsidian/annot-view/model.ts";
import type { FollowMode } from "@zotlit/annotations/obsidian/annot-view/store.ts";
import { DEFAULT_FOLLOW_MODE } from "@zotlit/annotations/obsidian/annot-view/view-state.ts";
import { makeAtomRegistry } from "@zotlit/plugin-kernel/atom-registry.ts";

import type { FollowModeCommandTarget } from "./register.ts";
import { addFollowModeCommands } from "./register.ts";

function view(
  state: { followMode?: FollowMode; pinnable?: string | null } = {},
  gestures: Partial<NonNullable<FollowModeCommandTarget["gestures"]>> = {},
) {
  const { followMode = "active-tab", pinnable = "ABCD2345" } = state;
  return {
    model: makeAnnotViewModel({
      followMode,
      previousMode: DEFAULT_FOLLOW_MODE,
      pinnedItemKey: followMode === "pinned" ? "ABCD2345" : null,
    }),
    snapshot: { pinnable },
    gestures: {
      onSetFollowMode: vi.fn(),
      onPinCurrentItem: vi.fn(),
      onPinItem: vi.fn(),
      onUnpin: vi.fn(),
      ...gestures,
    },
  };
}

function register(
  target: FollowModeCommandTarget | null,
  registry = makeAtomRegistry(),
) {
  const commands: Command[] = [];
  addFollowModeCommands(
    { addCommand: (command) => (commands.push(command), command) },
    registry,
    () => target,
  );
  const byId = (id: string) => {
    const command = commands.find((entry) => entry.id === id)!;
    return {
      get offered() {
        return command.checkCallback!(true) === true;
      },
      run() {
        command.checkCallback!(false);
      },
    };
  };
  return { commands, byId };
}

describe("the five Follow Mode commands", () => {
  it("gives each command an id and a name of its own", () => {
    const { commands } = register(view());

    expect(new Set(commands.map((command) => command.id)).size).toBe(
      commands.length,
    );
    expect(new Set(commands.map((command) => command.name)).size).toBe(
      commands.length,
    );
  });

  it("offers none of them while no Annotation View is open", () => {
    const { commands } = register(null);

    expect(
      commands.every((command) => command.checkCallback!(true) === false),
    ).toBe(true);
  });

  it("switches the mode the palette offers", () => {
    const target = view();
    const { byId } = register(target);

    byId("annot-view-follow-zotero-reader").run();
    expect(target.gestures.onSetFollowMode).toHaveBeenCalledWith(
      "zotero-reader",
    );
  });

  it("drops Pin current item when the source names no Item", () => {
    const blocked = view({ pinnable: null });
    const { byId } = register(blocked);

    byId("annot-view-pin-current-item").run();
    expect(blocked.gestures.onPinCurrentItem).not.toHaveBeenCalled();
  });

  it("swaps Pin current item for Unpin while pinned", () => {
    const pinned = view({ followMode: "pinned" });
    const { byId } = register(pinned);

    byId("annot-view-unpin").run();
    expect(pinned.gestures.onUnpin).toHaveBeenCalledTimes(1);
  });

  it("reads the Follow Mode the registry holds for the view", () => {
    const target = view();
    const registry = makeAtomRegistry();
    const release = registry.mount(target.model.state);
    const { byId } = register(target, registry);
    const followActiveTab = byId("annot-view-follow-active-tab");
    expect(followActiveTab.offered).toBe(false);

    registry.set(target.model.state, {
      followMode: "zotero-reader",
      previousMode: DEFAULT_FOLLOW_MODE,
      pinnedItemKey: null,
    });

    expect(followActiveTab.offered).toBe(true);
    release();
    registry.dispose();
  });

  it("keeps the item picker offered in every mode", () => {
    for (const mode of ["active-tab", "zotero-reader", "pinned"] as const) {
      const target = view({ followMode: mode });
      const { byId } = register(target);
      byId("annot-view-pin-item").run();
      expect(target.gestures.onPinItem).toHaveBeenCalledTimes(1);
    }
  });
});
