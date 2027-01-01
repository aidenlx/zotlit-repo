import type { HoverAction } from "#core/citation-index/settings.ts";
import type { CitationPopoverShape } from "#obsidian/citation-popover/service.ts";
import { Effect } from "effect";
import type { HoverPopover } from "obsidian";
import { PopoverState } from "obsidian";
import { describe, expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { Settings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { NO_ADDITIONS } from "./adapter.ts";
import { CITATION_POPOVER } from "./display.ts";
import { wrapNodeHover } from "./hover.ts";
import type { GraphLeafMembers } from "./install.ts";

const NOTE = "Doe 2024.md";
const OTHER_NOTE = "Pine 2023.md";
const PLAIN_NOTE = "Draft.md";

function hoveredGraph(action: HoverAction) {
  const engine = stubService<GraphLeafMembers["engine"]>("GraphEngine", {
    hoverPopover: null,
    lastHoverLink: null,
    options: { [CITATION_POPOVER]: true },
  });
  const targets: string[] = [];
  let anchors = 0;
  const obsidianUnhover = () => {
    const popover = engine.hoverPopover;
    if (!popover) return;
    popover.onTarget = false;
    popover.transition();
  };
  const renderer = stubService<GraphLeafMembers["renderer"]>("GraphRenderer", {
    onNodeHover: (_event, id) => {
      obsidianUnhover();
      const popover = engine.hoverPopover;
      if (popover && engine.lastHoverLink === id) {
        popover.onTarget = true;
        popover.transition();
        return;
      }
      engine.lastHoverLink = id;
      show(null);
    },
    onNodeUnhover: obsidianUnhover,
    setData: () => {},
    containerEl: stubService<HTMLElement>("graph container", {
      win: stubService<Window & typeof globalThis>("graph window", {
        devicePixelRatio: 1,
      }),
      createDiv: () =>
        stubService<HTMLDivElement>("anchor", {
          id: `anchor ${++anchors}`,
          style: stubService<CSSStyleDeclaration>("anchor style", {}),
          remove: () => {},
          contains: () => false,
        }),
    }),
    nodeLookup: { [NOTE]: { x: 10, y: 20 }, [OTHER_NOTE]: { x: 30, y: 40 } },
    scale: 1,
    panX: 0,
    panY: 0,
  });
  const show = (targetEl: HTMLElement | null) => {
    targets.push(targetEl?.id ?? "no target");
    engine.hoverPopover = stubService<HoverPopover>("HoverPopover", {
      targetEl,
      state: PopoverState.Shown,
      onTarget: true,
      transition() {
        this.state = this.onTarget ? PopoverState.Shown : PopoverState.Hiding;
      },
      hide: () => {},
    });
  };
  const pagePreview = (targetEl: HTMLElement) => {
    if (engine.hoverPopover?.targetEl !== targetEl) show(targetEl);
  };
  const wrapped = wrapNodeHover(
    stubService<GraphLeafMembers>("GraphLeafMembers", { engine, renderer }),
    {
      workspace: {
        trigger: (_name, link) => pagePreview((link as HoverPopover).targetEl!),
      },
      metadataCache: {
        getCache: (path) =>
          path === PLAIN_NOTE
            ? null
            : { frontmatter: { "zotero-key": "PINE2345" } },
      },
      settings: {
        current: Effect.succeed(
          stubService<Settings>("Settings", {
            "citation.hover-action": action,
            "citation.hover-require-mod-source": false,
            "citation.hover-require-mod-live-preview": false,
            "citation.hover-require-mod-reading": false,
            "citation.hover-require-mod-graph": false,
          }),
        ),
      },
      citationPopover: stubService<CitationPopoverShape>("CitationPopover", {
        showWork: ({ targetEl }) => Effect.sync(() => show(targetEl)),
        hide: () => Effect.void,
      }),
      bridge: {
        runSync: (effect) => Effect.runSync(effect),
        runAndForget: (effect) => {
          Effect.runSync(effect);
        },
      },
      open: () => {},
    },
    () => NO_ADDITIONS,
  );
  const canvas = stubService<HTMLCanvasElement>("graph canvas", {});
  return {
    targets,
    engine,
    obsidianPoll: () => {
      const popover = engine.hoverPopover!;
      popover.onTarget = popover.targetEl!.contains(canvas);
      popover.transition();
    },
    enter: (id: string) =>
      renderer.onNodeHover(
        stubService<PointerEvent>("pointer event", { pointerType: "mouse" }),
        id,
        "",
      ),
    leave: () => renderer.onNodeUnhover(),
    [Symbol.dispose]: () => wrapped[Symbol.dispose](),
  };
}

describe("Graph node hovers", () => {
  it("gives a return to the node of the shown popover the same target", () => {
    using graph = hoveredGraph("popover");
    graph.enter(NOTE);
    graph.leave();
    graph.enter(NOTE);
    graph.leave();
    graph.enter(OTHER_NOTE);

    expect(graph.targets).toEqual(["anchor 1", "anchor 1", "anchor 2"]);
  });

  it("keeps the page preview open on a return to its node", () => {
    using graph = hoveredGraph("page-preview");
    graph.enter(NOTE);
    const preview = graph.engine.hoverPopover!;
    graph.leave();
    expect(preview.state).toBe(PopoverState.Hiding);

    graph.enter(NOTE);

    expect(graph.engine.hoverPopover === preview).toBe(true);
    expect(preview.state).toBe(PopoverState.Shown);
  });

  it("opens the page preview of a plain note again on a return from a citation node", () => {
    using graph = hoveredGraph("popover");
    graph.enter(PLAIN_NOTE);
    graph.leave();
    graph.enter(NOTE);
    graph.leave();
    graph.enter(PLAIN_NOTE);

    expect(graph.targets).toEqual(["no target", "anchor 1", "no target"]);
  });

  it("keeps the popover shown through each poll until the pointer leaves its node", () => {
    using graph = hoveredGraph("popover");
    graph.enter(NOTE);
    const popover = graph.engine.hoverPopover!;
    graph.obsidianPoll();
    expect(popover.state).toBe(PopoverState.Shown);

    graph.leave();
    graph.obsidianPoll();

    expect(popover.state).toBe(PopoverState.Hiding);
  });

  it("lets the popover of the node before close through a poll on the next node", () => {
    using graph = hoveredGraph("page-preview");
    graph.enter(NOTE);
    const popover = graph.engine.hoverPopover!;
    graph.leave();
    graph.enter(OTHER_NOTE);
    graph.engine.hoverPopover = popover;
    graph.obsidianPoll();

    expect(popover.state).toBe(PopoverState.Hiding);
  });
});
