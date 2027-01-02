/** @jsxImportSource preact */
import type { Edge } from "#/core/shell/edge.ts";
import type { OfferedTool, ToolWords } from "#/core/shell/tools.ts";
import { useAtomValue } from "@effect/atom-react";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";

import { watchTouchHold } from "@zotlit/ui/hold.ts";

import { ToolButton } from "./native/tool-button.tsx";
import { SlidingLane } from "./sliding-lane.ts";
import { ToolWordsBox } from "./tool-words.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { isUpright } from "#/core/shell/edge.ts";
import { isSameTool } from "#/core/shell/removal.ts";
import { offeredTools } from "#/core/shell/tools.ts";

export type ToolbarParts = typeof import("./ui/toolbar.tsx");

const NAME_AFTER_MS = 420;
const HOLD_SLOP_PX = 10;
const KEYS = 6;

const indexOf = (offered: readonly OfferedTool[], tool: ToolWords["tool"]) =>
  offered.findIndex(({ key }) => isSameTool(key, tool));

export function ToolLane(props: {
  readonly toolbar: ToolbarParts;
  readonly nameSide: Edge;
  readonly toolsShareRoom?: boolean;
  readonly grip?: ComponentChildren;
}): JSX.Element {
  const { host, shell, contributed, hand, registry, tools, actions } =
    useChrome();
  const { nameSide, toolsShareRoom = false } = props;
  const { Toolbar, ToolbarItem } = props.toolbar;
  const upright = isUpright(nameSide);
  const offered = offeredTools(useAtomValue(contributed));
  const inHand = useAtomValue(hand);
  const handIndex = inHand ? indexOf(offered, inHand) : -1;
  const isPanelOpen = useAtomValue(shell).tool === "panel";
  const chosen = handIndex < 0 ? null : handIndex;
  const count = offered.length;
  const laneRef = useRef<HTMLDivElement>(null);
  const slidingRef = useRef<SlidingLane>(null);

  useLayoutEffect(() => {
    const lane = laneRef.current!;
    const sliding = new SlidingLane(lane);
    slidingRef.current = sliding;
    return () => sliding[Symbol.dispose]();
  }, []);
  useLayoutEffect(
    () => slidingRef.current!.show({ count, chosen, upright, toolsShareRoom }),
    [count, chosen, upright, toolsShareRoom],
  );
  useEffect(() => {
    const lane = laneRef.current!;
    const lifetime = new AbortController();
    watchTouchHold(lane, {
      signal: lifetime.signal,
      afterMs: NAME_AFTER_MS,
      slopPx: HOLD_SLOP_PX,
      onHold: ({ target }) => {
        const index = [...lane.children].findIndex((tool) =>
          tool.contains(target as Node),
        );
        const it = offeredTools(registry.get(contributed))[index];
        const name = it && { tool: it.key, text: it.tool.name };
        tools.tell(name ? { kind: "held-name", ...name } : null);
        return () => tools.tell(name ? { kind: "name", ...name } : null);
      },
    });
    return () => lifetime.abort();
  }, [contributed, registry, tools]);

  return (
    <>
      {props.grip}
      <Toolbar
        label={host.t("pdf_reader_tool_bar")}
        upright={upright}
        className="zpr:flex zpr:min-h-0 zpr:min-w-0 zpr:flex-1 zpr:data-[orientation=vertical]:flex-col"
      >
        <div
          ref={laneRef}
          data-orientation={upright ? "vertical" : "horizontal"}
          data-ignore-swipe="true"
          onScroll={() => slidingRef.current?.fade()}
          className="zpr:flex zpr:min-h-0 zpr:min-w-0 zpr:flex-1 zpr:items-center zpr:overflow-x-auto zpr:overflow-y-hidden zpr:overscroll-contain zpr:[--scrollbar-native-width:none] zpr:[scrollbar-width:none] zpr:[&::-webkit-scrollbar]:hidden zpr:[mask-image:linear-gradient(to_right,transparent,currentcolor_var(--zpr-fade-start,0px),currentcolor_calc(100%-var(--zpr-fade-end,0px)),transparent)] zpr:data-[orientation=vertical]:flex-col zpr:data-[orientation=vertical]:overflow-x-hidden zpr:data-[orientation=vertical]:overflow-y-auto zpr:data-[orientation=vertical]:[mask-image:linear-gradient(to_bottom,transparent,currentcolor_var(--zpr-fade-start,0px),currentcolor_calc(100%-var(--zpr-fade-end,0px)),transparent)]"
        >
          {offered.map(({ key, tool }, index) => {
            const opens = index === chosen && tool.options !== null;
            return (
              <ToolbarItem key={`${key.extension} ${key.id}`}>
                <ToolButton
                  icon={tool.icon}
                  part="tool"
                  data-tool={key.id}
                  label={tool.name}
                  blockedReason={tool.blocked}
                  isActive={index === chosen}
                  aria-pressed={index === chosen}
                  aria-haspopup={opens ? "dialog" : undefined}
                  aria-expanded={opens ? isPanelOpen : undefined}
                  color={tool.color}
                  panelSide={opens ? nameSide : null}
                  aria-keyshortcuts={
                    index < KEYS ? `Alt+${index + 1}` : undefined
                  }
                  data-tooltip-position={nameSide}
                  onClick={() => tools.take(key)}
                  className={
                    toolsShareRoom ? "zpr:h-full zpr:w-(--zpr-tool)" : undefined
                  }
                />
              </ToolbarItem>
            );
          })}
        </div>
        <ToolbarItem>
          <ToolButton
            icon="lucide-x"
            part="tools-done"
            label={host.t("pdf_reader_tools_done")}
            data-tooltip-position={nameSide}
            onClick={() => actions.send({ type: "close-tool" })}
            className={toolsShareRoom ? "zpr:h-full zpr:min-w-11" : undefined}
          />
        </ToolbarItem>
      </Toolbar>
      <ToolWordsBox
        side={nameSide}
        levelWith={({ tool }) =>
          laneRef.current?.children[
            indexOf(offeredTools(registry.get(contributed)), tool)
          ]
        }
      />
    </>
  );
}
