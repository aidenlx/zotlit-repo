import type {
  CitationPopoverShape,
  WorkHoverRequest,
} from "#obsidian/citation-popover/service.ts";
import type { NavigationPane } from "#obsidian/citekey-navigation/index.ts";
import { Effect } from "effect";
import { around } from "monkey-around";
import type {
  GraphData,
  HoverPopover,
  MetadataCache,
  Workspace,
} from "obsidian";
import { Keymap } from "obsidian";

import { refusePopovers } from "@zotlit/obsidian-kit/hover-popover.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import {
  withLogCategory,
  logLevelEnabled,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { itemKeyFromFrontmatter } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import type { GraphCitationAdditions } from "./adapter.ts";
import { CITATION_POPOVER } from "./display.ts";
import type { GraphLeafMembers } from "./install.ts";
import { rowFlag } from "./rows.ts";

import {
  hoverPreferences,
  triggerCitekeyHover,
} from "#obsidian/citekey-navigation/index.ts";
import "./style.css";

interface PopoverBridge {
  runAndForget: EffectBridge["runAndForget"];
  runSync: EffectBridge["runSync"];
}

export interface NodeHoverDeps {
  workspace: Pick<Workspace, "trigger">;
  metadataCache: Pick<MetadataCache, "getCache">;
  settings: Pick<PluginSettings["Service"], "current">;
  citationPopover: Pick<CitationPopoverShape, "showWork" | "hide">;
  bridge: PopoverBridge;
  open: (indexedKey: string, pane: NavigationPane) => void;
}

interface NodeHoverContext {
  members: GraphLeafMembers;
  deps: NodeHoverDeps;
  stand: NodeStand;
  additions: () => GraphCitationAdditions;
}

export function wrapNodeHover(
  members: GraphLeafMembers,
  deps: NodeHoverDeps,
  additions: () => GraphCitationAdditions,
): Disposable {
  const { renderer } = members;
  const stand = new NodeStand(members, deps.citationPopover, deps.bridge);
  const context: NodeHoverContext = { members, deps, stand, additions };
  const stack = new DisposableStack();
  stack.defer(
    around(renderer, {
      onNodeHover: (native) => (evt, id, type) => {
        if (!hoverNode(context, evt, id)) native(evt, id, type);
      },
      onNodeUnhover: (native) => () => {
        stand.release();
        native();
        stand.retire();
      },
      setData: (native) => (data) => {
        const result = native(data);
        const enabled = rowFlag(members.engine, CITATION_POPOVER, false);
        stand.retainNodes(enabled ? data.nodes : {});
        if (!enabled) stand.release();
        return result;
      },
    }),
  );
  stack.use(refusePopovers((popover) => stand.supersedes(popover)));
  stack.use(stand);
  return stack;
}

function hoverNode(
  { additions, stand, deps, members }: NodeHoverContext,
  evt: MouseEvent,
  id: string,
): boolean {
  if (!rowFlag(members.engine, CITATION_POPOVER, false)) return false;
  const settings = deps.bridge.runSync(deps.settings.current);
  const drawn = additions();
  const node = hoveredNode(id, drawn, deps);
  if (node === null) return false;
  const { action } = hoverPreferences(settings);
  if (action === "off") return false;
  const { pointerType } = evt as Partial<PointerEvent>;
  if (pointerType !== undefined && pointerType !== "mouse") {
    if (logLevelEnabled("trace"))
      deps.bridge.runSync(
        Effect.logTrace("Graph node hover suppressed").pipe(
          Effect.annotateLogs({ id, reason: "not-a-mouse" }),
          withLogCategory("graph-citations"),
        ),
      );
    return true;
  }
  if (
    action === "popover" &&
    settings["citation.hover-require-mod-graph"] &&
    !Keymap.isModifier(evt, "Mod")
  ) {
    if (logLevelEnabled("trace"))
      deps.bridge.runSync(
        Effect.logTrace("Graph node hover suppressed").pipe(
          Effect.annotateLogs({ id, reason: "needs-mod" }),
          withLogCategory("graph-citations"),
        ),
      );
    return true;
  }
  const position = nodeScreenPosition(members.renderer, id);
  if (position === null) {
    deps.bridge.runSync(
      Effect.logWarning(
        "Graph node has no place in the renderer; hover left native",
      ).pipe(
        Effect.annotateLogs({
          id,
        }),
        withLogCategory("graph-citations"),
      ),
    );
    return false;
  }
  if (action === "page-preview") {
    if (node.work.kind === "citekey") return true;
    triggerCitekeyHover(deps.workspace, {
      event: evt,
      hoverParent: members.engine,
      targetEl: stand.take(position, id),
      linktext: node.id,
      sourcePath: "",
    });
    return true;
  }
  if (logLevelEnabled("debug"))
    deps.bridge.runSync(
      Effect.logDebug("Graph node shows its entry").pipe(
        Effect.annotateLogs({ id, work: node.work }),
        withLogCategory("graph-citations"),
      ),
    );
  deps.bridge.runAndForget(
    deps.citationPopover.showWork({
      event: evt,
      hoverParent: members.engine,
      targetEl: stand.take(position, id),
      work: node.work,
      open: deps.open,
    }),
  );
  return true;
}

interface HoveredNode {
  id: string;
  work: WorkHoverRequest["work"];
}

function hoveredNode(
  id: string,
  additions: GraphCitationAdditions,
  deps: NodeHoverDeps,
): HoveredNode | null {
  const citekey = additions.citedWorkNodes.get(id);
  if (citekey !== undefined) return { id, work: { kind: "citekey", citekey } };
  const indexedKey = itemKeyFromFrontmatter(deps.metadataCache.getCache(id));
  return indexedKey === null
    ? null
    : { id, work: { kind: "item", indexedKey } };
}

interface NodePosition {
  left: number;
  top: number;
}

function nodeScreenPosition(
  renderer: GraphLeafMembers["renderer"],
  id: string,
): NodePosition | null {
  const { nodeLookup, scale, panX, panY, containerEl } = renderer;
  const node = nodeLookup[id];
  if (!node) return null;
  const ratio = containerEl.win.devicePixelRatio;
  return {
    left: (node.x * scale + panX) / ratio,
    top: (node.y * scale + panY) / ratio,
  };
}

class NodeStand implements Disposable {
  readonly #members: GraphLeafMembers;
  readonly #citationPopover;
  readonly #anchors = new Map<HTMLElement, string>();
  #standing: HTMLElement | null = null;

  readonly bridge: Pick<PopoverBridge, "runSync">;

  constructor(
    members: GraphLeafMembers,
    citationPopover: Pick<CitationPopoverShape, "hide">,
    bridge: Pick<PopoverBridge, "runSync">,
  ) {
    this.bridge = bridge;

    this.#members = members;
    this.#citationPopover = citationPopover;
  }

  take(position: NodePosition, id: string): HTMLElement {
    this.retire();
    const element = this.#returnTo(id) ?? this.#build();
    element.style.left = `${position.left}px`;
    element.style.top = `${position.top}px`;
    this.#anchors.set(element, id);
    this.#standing = element;
    return element;
  }

  release(): void {
    const { engine } = this.#members;
    // Obsidian takes the shown popover for the preview of `lastHoverLink`.
    if (this.#standing && engine.hoverPopover?.targetEl === this.#standing)
      engine.lastHoverLink = null;
    this.#standing = null;
  }

  /**
   * Obsidian requests the preview of a plain node without a target, and shows it
   * even after the pointer has moved on to a citation node.
   */
  supersedes({ parent, targetEl }: HoverPopover): boolean {
    return (
      this.#standing !== null &&
      parent === this.#members.engine &&
      targetEl === null
    );
  }

  retire(): void {
    const standing = this.#members.engine.hoverPopover?.targetEl ?? null;
    for (const anchor of this.#anchors.keys()) {
      if (anchor === standing) continue;
      anchor.remove();
      this.#anchors.delete(anchor);
    }
  }

  retainNodes(nodes: GraphData["nodes"]): void {
    for (const [anchor, id] of this.#anchors) {
      if (Object.hasOwn(nodes, id)) continue;
      this.bridge.runSync(
        this.#citationPopover.hide(this.#members.engine, anchor),
      );
      const popover = this.#members.engine.hoverPopover;
      if (popover?.targetEl === anchor) popover.hide();
      anchor.remove();
      if (this.#standing === anchor) this.#standing = null;
      this.#anchors.delete(anchor);
    }
  }

  [Symbol.dispose](): void {
    this.release();
    this.bridge.runSync(this.#citationPopover.hide(this.#members.engine));
    const popover = this.#members.engine.hoverPopover;
    if (popover?.targetEl && this.#anchors.has(popover.targetEl))
      popover.hide();
    for (const anchor of this.#anchors.keys()) anchor.remove();
    this.#anchors.clear();
  }

  #returnTo(id: string): HTMLElement | null {
    const popover = this.#members.engine.hoverPopover;
    const anchor = popover?.targetEl;
    if (!anchor || this.#anchors.get(anchor) !== id) return null;
    // Page preview ignores a hover of the target that it shows.
    popover.onTarget = true;
    popover.transition();
    return anchor;
  }

  #build(): HTMLElement {
    const anchor = this.#members.renderer.containerEl.createDiv({
      cls: "zt-graph-hover-anchor",
      attr: { "data-graph-hover-anchor": "" },
    });
    // Every 500 ms, Obsidian asks the target of a popover whether it contains
    // the element under the pointer. For a node that is the canvas.
    anchor.contains = () => this.#standing === anchor;
    return anchor;
  }
}
