/** @jsxImportSource preact */
import type { BarExtent, BarPlace, BarRoom, Edge } from "#/core/shell/edge.ts";
import type { ReaderStringKey } from "#/generated/strings.ts";
import { useAtomValue } from "@effect/atom-react";
import type { JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import type { Pull } from "@zotlit/ui/pull.ts";
import { watchPull } from "@zotlit/ui/pull.ts";

import {
  hideArrowsFromExtensions,
  useKeepFocusInReader,
  useReturnFocusToTools,
} from "./focus.ts";
import { IconButton } from "./native/icon-button.tsx";
import type { ToolbarParts } from "./tool-lane.tsx";
import { ToolLane } from "./tool-lane.tsx";
import { useToolPopover } from "./tool-panel.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import {
  cornerOf,
  EDGES,
  isUpright,
  landingPlace,
  placeOn,
  sizeAt,
} from "#/core/shell/edge.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";

const ON_EDGE: Readonly<
  Record<
    Edge,
    {
      readonly name: ReaderStringKey;
      readonly icon: string;
      readonly paperSide: Edge;
    }
  >
> = {
  top: {
    name: "pdf_reader_tool_bar_top",
    icon: "lucide-arrow-up",
    paperSide: "bottom",
  },
  bottom: {
    name: "pdf_reader_tool_bar_bottom",
    icon: "lucide-arrow-down",
    paperSide: "top",
  },
  left: {
    name: "pdf_reader_tool_bar_left",
    icon: "lucide-arrow-left",
    paperSide: "right",
  },
  right: {
    name: "pdf_reader_tool_bar_right",
    icon: "lucide-arrow-right",
    paperSide: "left",
  },
};

const EDGE_OF_KEY: Readonly<Partial<Record<string, Edge>>> = {
  ArrowUp: "top",
  ArrowDown: "bottom",
  ArrowLeft: "left",
  ArrowRight: "right",
};

interface Measured {
  readonly bar: BarExtent;
  readonly room: BarRoom;
}

const railOf = (layer: HTMLElement) =>
  layer.parentElement!.querySelector("[data-zpr-part='rail']")!;

function measure(layer: HTMLElement, bar: HTMLElement): Measured {
  const { localX, localY } = clientFrame(layer);
  const { left, top, right, bottom } = railOf(layer).getBoundingClientRect();
  const { offsetWidth, offsetHeight } = bar;
  const lane = bar.querySelector("[role='toolbar'] > :first-child")!;
  const hidden =
    lane.scrollWidth - lane.clientWidth + lane.scrollHeight - lane.clientHeight;
  return {
    bar: {
      length: Math.max(offsetWidth, offsetHeight) + hidden,
      thickness: Math.min(offsetWidth, offsetHeight),
    },
    room: {
      width: layer.clientWidth,
      height: layer.clientHeight,
      rail: {
        left: localX(left),
        top: localY(top),
        right: localX(right),
        bottom: localY(bottom),
      },
    },
  };
}

function glide(bar: HTMLElement, from: DOMRect): void {
  const window = bar.ownerDocument.defaultView!;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const { bounds: now, scale } = clientFrame(bar);
  const dx = from.left + from.width / 2 - now.left - now.width / 2;
  const dy = from.top + from.height / 2 - now.top - now.height / 2;
  bar.animate(
    [
      { transform: `translate(${dx / scale}px, ${dy / scale}px)` },
      { transform: "none" },
    ],
    { duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" },
  );
}

function Landing({ bar, room }: Measured): JSX.Element | null {
  const to = useAtomValue(useChrome().barPull);
  if (!to) return null;
  // With no layer of its own (will-change), the frame leaves a piece behind when it jumps to another edge on an iPad.
  return (
    <div
      data-zpr-part="tool-landing"
      style={{ ...cornerOf(to, bar, room), ...sizeAt(to.edge, bar, room) }}
      className="zpr:absolute zpr:rounded-md zpr:border-2 zpr:border-dashed zpr:border-accent zpr:will-change-transform"
    />
  );
}

function useEndPullWhenCancelled(
  isPulled: boolean,
  pullRef: RefObject<Pull | null>,
): void {
  useLayoutEffect(() => {
    if (!isPulled) pullRef.current?.cancel();
  }, [isPulled, pullRef]);
}

export function MovableBar(props: {
  readonly toolbar: ToolbarParts;
}): JSX.Element {
  const { host, actions, barPlace, barPull, registry, tools } = useChrome();
  const place = useAtomValue(barPlace);
  const isPulled = useAtomValue(barPull) !== null;
  const layerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const keepFocusInReader = useKeepFocusInReader();
  useToolPopover(barRef, ON_EDGE[place.edge].paperSide);
  useReturnFocusToTools(barRef);
  const pullRef = useRef<Pull>(null);
  const [measured, setMeasured] = useState<Measured | null>(null);
  const [movedFrom, setMovedFrom] = useState<DOMRect | null>(null);
  const upright = isUpright(place.edge);

  useLayoutEffect(() => {
    const layer = layerRef.current!;
    const bar = barRef.current!;
    const pane = layer.parentElement!;
    const look = () => {
      const paper = actions.paperInView();
      const { localX, localY, scale } = clientFrame(pane);
      Object.assign(layer.style, {
        left: `${localX(paper.left)}px`,
        top: `${localY(paper.top)}px`,
        width: `${(paper.right - paper.left) / scale}px`,
        height: `${(paper.bottom - paper.top) / scale}px`,
      });
      setMeasured(measure(layer, bar));
    };
    const { ResizeObserver } = layer.ownerDocument.defaultView!;
    const observer = new ResizeObserver(look);
    for (const element of [pane, bar, railOf(layer)]) observer.observe(element);
    look();
    const stop = host.lowerEdge.subscribe(look);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [actions, host]);

  useEffect(() => {
    const layer = layerRef.current!;
    const bar = barRef.current!;
    const lifetime = new AbortController();
    pullRef.current = watchPull(bar, {
      signal: lifetime.signal,
      startsOn: (pressed) =>
        !pressed.closest("button") ||
        pressed.closest("[data-zpr-part='tool-grip']") !== null,
      onPull: ({ clientX, clientY, fromPressX, fromPressY }) => {
        const { localX, localY, scale } = clientFrame(layer);
        const now = registry.get(barPull) ?? registry.get(barPlace);
        tools.setLanding(
          landingPlace(
            { left: localX(clientX), top: localY(clientY) },
            { now: now.edge, ...measure(layer, bar) },
          ),
        );
        bar.style.transform = `translate(${fromPressX / scale}px, ${fromPressY / scale}px)`;
      },
      onEnd: (outcome) => {
        const to = registry.get(barPull);
        setMovedFrom(bar.getBoundingClientRect());
        bar.style.transform = "";
        if (outcome === "dropped" && to) tools.place(to);
        else tools.cancelPull();
      },
    });
    return () => lifetime.abort();
  }, [barPlace, barPull, registry, tools]);

  useEndPullWhenCancelled(isPulled, pullRef);

  useLayoutEffect(() => {
    if (movedFrom) glide(barRef.current!, movedFrom);
  }, [movedFrom]);

  const goTo = (next: BarPlace) => {
    setMovedFrom(barRef.current!.getBoundingClientRect());
    tools.place(next);
  };
  const openEdges = (grip: HTMLElement) =>
    host.menu(
      grip,
      EDGES.map((edge) => ({
        id: edge,
        icon: ON_EDGE[edge].icon,
        title: host.t(ON_EDGE[edge].name),
        checked: edge === place.edge,
        run: () => goTo(placeOn(edge)),
      })),
    );
  const size = measured && sizeAt(place.edge, measured.bar, measured.room);
  return (
    <div
      ref={layerRef}
      className="zpr:pointer-events-none zpr:absolute zpr:z-10"
    >
      {measured && <Landing {...measured} />}
      <div
        ref={barRef}
        data-zpr-part="tool-bar"
        data-edge={place.edge}
        data-orientation={upright ? "vertical" : "horizontal"}
        data-dragging={isPulled ? "" : undefined}
        data-ignore-swipe="true"
        style={{
          ...(measured && cornerOf(place, measured.bar, measured.room)),
          maxWidth: upright ? undefined : size?.width,
          maxHeight: upright ? size?.height : undefined,
        }}
        onMouseDown={keepFocusInReader}
        onKeyDown={hideArrowsFromExtensions}
        className="zpr:pointer-events-auto zpr:absolute zpr:flex zpr:w-max zpr:cursor-grab zpr:touch-none zpr:rounded-md zpr:border zpr:border-border zpr:bg-bar zpr:p-0.5 zpr:shadow-md zpr:select-none zpr:data-dragging:cursor-grabbing zpr:data-dragging:opacity-90 zpr:data-[orientation=vertical]:flex-col"
      >
        <ToolLane
          toolbar={props.toolbar}
          nameSide={ON_EDGE[place.edge].paperSide}
          grip={
            <div
              className="zpr:flex zpr:shrink-0"
              onKeyDown={(event) => {
                const edge = EDGE_OF_KEY[event.key];
                if (!edge) return;
                event.preventDefault();
                if (edge !== place.edge) goTo(placeOn(edge));
              }}
            >
              <IconButton
                icon={
                  upright ? "lucide-grip-horizontal" : "lucide-grip-vertical"
                }
                part="tool-grip"
                label={host.t("pdf_reader_tool_bar_move")}
                popup="menu"
                onClick={openEdges}
              />
            </div>
          }
        />
      </div>
    </div>
  );
}
