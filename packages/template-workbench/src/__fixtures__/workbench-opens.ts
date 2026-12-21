import { Effect } from "effect";
import type {
  View,
  ViewState,
  WorkspaceContainer,
  WorkspaceLeaf,
  WorkspaceRoot,
} from "obsidian";

import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

export interface WorkbenchOpen {
  readonly place: "window" | "split" | "tab";
  readonly from: WorkspaceLeaf | null;
  readonly type: string;
  readonly state: unknown;
}

export function workbenchOpens(onOpen?: (open: WorkbenchOpen) => void) {
  const opened: WorkbenchOpen[] = [];
  const container = stubService<WorkspaceContainer>("WorkspaceContainer", {
    focus: () => {},
  });
  const leaf = (place: WorkbenchOpen["place"], from: WorkspaceLeaf | null) =>
    stubService<WorkspaceLeaf>("WorkspaceLeaf", {
      setViewState: async (state: ViewState) => {
        const open = { place, from, type: state.type, state: state.state };
        opened.push(open);
        onOpen?.(open);
      },
      getContainer: () => container,
      view: stubService<View>("View", {}),
    });
  return {
    opened,
    container,
    workspace: {
      rootSplit: Effect.succeed(
        stubService<WorkspaceRoot>("WorkspaceRoot", {}),
      ),
      leavesOfType: () => Effect.succeed([]),
      openPopoutLeaf: () => Effect.sync(() => leaf("window", null)),
      createLeafBySplit: (from) => Effect.sync(() => leaf("split", from)),
      getLeaf: () => Effect.sync(() => leaf("tab", null)),
      revealLeaf: () => Effect.void,
    } satisfies Partial<Workspace["Service"]>,
  };
}
