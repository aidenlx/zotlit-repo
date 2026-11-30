import type { App, WorkspaceLeaf } from "obsidian";
import { ItemView } from "obsidian";
import { expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

it("closes an item view as Obsidian does: it unloads the view, then awaits onClose", async () => {
  const calls: string[] = [];
  class RecordedView extends ItemView {
    override getViewType(): string {
      return "recorded";
    }
    override getDisplayText(): string {
      return "Recorded";
    }
    override onunload(): void {
      calls.push("unload");
    }
    protected override onClose(): Promise<void> {
      calls.push("onClose");
      return Promise.resolve();
    }
  }
  const view = new RecordedView(
    stubService<WorkspaceLeaf & { app: App }>("WorkspaceLeaf", {
      app: stubService<App>("App", {}),
      updateHeader: () => {},
    }),
  );
  view.load();
  await view.close();
  expect(calls).toEqual(["unload", "onClose"]);
});
