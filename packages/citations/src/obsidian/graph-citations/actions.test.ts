import { Effect } from "effect";
import type {
  App,
  Command,
  PaneType,
  SplitDirection,
  ViewState,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import { TFile } from "obsidian";
import { afterAll, describe, expect, it, vi } from "vitest";

// @vitest-environment happy-dom
import {
  createMockPlugin,
  Keymap,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { anything } from "@zotlit/shared/__fixtures__/matchers";

import type { GraphCitationsActionDeps } from "./actions.ts";
import { addGraphCitationsActions } from "./actions.ts";

const bridge = openTestBridge();
afterAll(() => bridge[Symbol.asyncDispose]());

const DRAFT = new TFile();
DRAFT.path = "Draft.md";

interface OpenedLeaf {
  asked: unknown[];
  state?: ViewState;
}

interface FixtureOptions {
  graphEnabled?: boolean;
  activeFile?: TFile | null;
  featureEnabled?: boolean;
}

function setup(options: FixtureOptions = {}) {
  const opened: OpenedLeaf[] = [];
  const preset: { leaf: WorkspaceLeaf; showing?: string }[] = [];
  const leafStates = new WeakMap<WorkspaceLeaf, OpenedLeaf>();
  const mostRecent = stubService<WorkspaceLeaf>("WorkspaceLeaf", {});
  const workspace = stubService<Workspace>("Workspace", {
    getActiveFile: () => options.activeFile ?? null,
    getMostRecentLeaf: () => mostRecent,
    getLeaf: (
      newLeaf?: PaneType | boolean,
      direction?: SplitDirection,
    ): WorkspaceLeaf => {
      const asked = [newLeaf, direction].filter(
        (argument) => argument !== undefined,
      );
      const record: OpenedLeaf = { asked };
      opened.push(record);
      const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        setViewState: (state: ViewState) => {
          record.state = state;
          return Promise.resolve();
        },
      });
      leafStates.set(leaf, record);
      return leaf;
    },
  });
  const app = stubService<App>("App", {
    workspace,
    lastEvent: new KeyboardEvent("keydown"),
    internalPlugins: {
      getEnabledPluginById: (id: string) =>
        id === "graph" && (options.graphEnabled ?? true) ? {} : null,
    },
  });
  const plugin = createMockPlugin();
  const presetApplied = Promise.withResolvers<void>();
  const deps: GraphCitationsActionDeps = {
    app,
    graphCitations: {
      enabled: Effect.succeed(options.featureEnabled ?? true),
      applyPreset: vi.fn((leaf: WorkspaceLeaf) =>
        Effect.sync(() => {
          preset.push({ leaf, showing: leafStates.get(leaf)?.state?.type });
          presetApplied.resolve();
        }),
      ),
    },
    bridge,
  };
  addGraphCitationsActions(plugin, deps);
  const command = (id: string): Command => plugin.commands.get(id)!;
  return {
    app,
    deps,
    plugin,
    opened,
    preset,
    commandSettled: presetApplied.resolve,
    mostRecent,
    command,
    async run(id: string): Promise<void> {
      const { callback, checkCallback } = command(id);
      if (callback) await callback();
      else {
        const ran = checkCallback!(false);
        if (ran) await presetApplied.promise;
      }
    },
  };
}

describe("addGraphCitationsActions", () => {
  it("opens the global graph where the native command opens it, then presets it", async () => {
    const isModEvent = vi.spyOn(Keymap, "isModEvent").mockReturnValue("tab");
    const fixture = setup();

    await fixture.run("open-citation-graph");

    expect(isModEvent).toHaveBeenCalledWith(fixture.app.lastEvent);
    expect(fixture.opened).toEqual([
      { asked: ["tab"], state: { type: "graph", active: true, state: {} } },
    ]);
    expect(fixture.preset).toEqual([{ leaf: anything(), showing: "graph" }]);
    isModEvent.mockRestore();
  });

  it("opens the local graph as a vertical split grouped to the pane it came from", async () => {
    const fixture = setup({ activeFile: DRAFT });

    await fixture.run("open-local-citation-graph");

    expect(fixture.opened).toEqual([
      {
        asked: ["split", "vertical"],
        state: {
          type: "localgraph",
          active: true,
          group: fixture.mostRecent,
          state: { file: "Draft.md" },
        },
      },
    ]);
    expect(fixture.preset).toEqual([
      { leaf: anything(), showing: "localgraph" },
    ]);
  });
});
