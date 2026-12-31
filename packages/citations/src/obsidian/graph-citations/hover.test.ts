import type { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { Effect } from "effect";
import type { HoverPopover } from "obsidian";
import { PopoverState } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { Settings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { citedWorkNodeId, NO_ADDITIONS } from "./adapter.ts";
import { CITATION_POPOVER } from "./display.ts";
import type { NodeHoverDeps } from "./hover.ts";
import { wrapNodeHover } from "./hover.ts";
import type { GraphLeafMembers } from "./install.ts";

const NODE = citedWorkNodeId("doe2024");

function hoveredGraph() {
  const engine = stubService<GraphLeafMembers["engine"]>("GraphEngine", {
    hoverPopover: null,
    options: { [CITATION_POPOVER]: true },
  });
  const renderer = stubService<GraphLeafMembers["renderer"]>("GraphRenderer", {
    onNodeHover: () => {},
    onNodeUnhover: () => {
      if (engine.hoverPopover) engine.hoverPopover.onTarget = false;
    },
    setData: () => {},
    containerEl: stubService<HTMLElement>("graph container", {
      win: stubService<Window & typeof globalThis>("graph window", {
        devicePixelRatio: 1,
        setInterval: globalThis.setInterval,
        clearInterval: globalThis.clearInterval,
      }),
      createDiv: () =>
        stubService<HTMLDivElement>("anchor", {
          style: stubService<CSSStyleDeclaration>("anchor style", {}),
          remove: () => {},
        }),
    }),
    nodeLookup: { [NODE]: { x: 10, y: 20 } },
    scale: 1,
    panX: 0,
    panY: 0,
  });
  const targets: HTMLElement[] = [];
  const deps: NodeHoverDeps = {
    workspace: { trigger: () => {} },
    metadataCache: { getCache: () => null },
    settings: {
      current: Effect.succeed(
        stubService<Settings>("Settings", {
          "citation.hover-action": "popover",
          "citation.hover-require-mod-source": false,
          "citation.hover-require-mod-live-preview": false,
          "citation.hover-require-mod-reading": false,
          "citation.hover-require-mod-graph": false,
        }),
      ),
    },
    citationPopover: stubService<CitationPopover["Service"]>(
      "CitationPopover",
      {
        showWork: ({ targetEl }) =>
          Effect.sync(() => {
            targets.push(targetEl);
          }),
        hide: () => Effect.void,
      },
    ),
    bridge: {
      runSync: (effect) => Effect.runSync(effect),
      runAndForget: (effect) => {
        Effect.runSync(effect);
      },
    },
    open: () => {},
  };
  const wrapped = wrapNodeHover(
    stubService<GraphLeafMembers>("GraphLeafMembers", { engine, renderer }),
    deps,
    () => ({ ...NO_ADDITIONS, citedWorkNodes: new Map([[NODE, "doe2024"]]) }),
  );
  return {
    targets,
    enter: () =>
      renderer.onNodeHover(
        stubService<PointerEvent>("pointer event", { pointerType: "mouse" }),
        NODE,
        "unresolved",
      ),
    leave: () => renderer.onNodeUnhover(),
    show(targetEl: HTMLElement) {
      const transition = vi.fn<() => void>();
      const popover = stubService<HoverPopover>("HoverPopover", {
        targetEl,
        state: PopoverState.Shown,
        onTarget: true,
        transition,
        hide: () => {},
      });
      engine.hoverPopover = popover;
      return { popover, transition };
    },
    [Symbol.dispose]: () => wrapped[Symbol.dispose](),
  };
}

describe("Graph node hovers", () => {
  it("keeps the shown popover when the pointer returns to its node", () => {
    using graph = hoveredGraph();
    graph.enter();
    const { popover, transition } = graph.show(graph.targets[0]!);
    graph.leave();
    expect(popover.onTarget).toBe(false);

    graph.enter();

    expect(graph.targets[1]).toBe(graph.targets[0]);
    expect(popover.onTarget).toBe(true);
    expect(transition).toHaveBeenCalledOnce();
  });
});
