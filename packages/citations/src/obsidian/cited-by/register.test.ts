import type { App, WorkspaceLeaf } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { openCitedByView } from "./register.ts";

describe("Cited By Sidebar registration", () => {
  it("reveals the first existing view instead of creating another", async () => {
    const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {});
    const getRightLeaf = vi.fn();
    const revealLeaf = vi.fn(() => Promise.resolve());
    const app = stubService<App>("App", {
      workspace: stubService<App["workspace"]>("Workspace", {
        getLeavesOfType: () => [leaf],
        getRightLeaf,
        revealLeaf,
      }),
    });

    await openCitedByView(app);

    expect(getRightLeaf).not.toHaveBeenCalled();
    expect(revealLeaf).toHaveBeenCalledWith(leaf);
  });
});
