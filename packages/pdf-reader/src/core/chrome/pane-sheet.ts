import type { CSSProperties, HTMLAttributes } from "preact";
import { useRef, useState } from "preact/hooks";

import type {
  Detent,
  DragSamples,
  SheetDetents,
} from "@zotlit/ui/sheet-drag.ts";
import { dragOffset, releaseVelocity, settle } from "@zotlit/ui/sheet-drag.ts";

import { clientFrame } from "#/core/viewer/client-frame.ts";

const DETENTS: SheetDetents = ["closed", "half", "full"];
const PAPER_TO_PRESS_PX = 48;

interface Pull {
  readonly startY: number;
  /** The card of a canvas scales what the pointer moves over. */
  readonly scale: number;
  readonly heights: { readonly half: number; readonly full: number };
  readonly samples: DragSamples;
}

/** For a narrow pane of a wide window: the sheet of the host is as wide as the window. */
export function usePaneSheet(onClose: () => void): {
  readonly raise: () => void;
  readonly style: CSSProperties;
  readonly strip: HTMLAttributes<HTMLDivElement> & {
    readonly "data-ignore-swipe": "true";
  };
} {
  const [detent, setDetent] = useState<Exclude<Detent, "closed">>("half");
  const [pulled, setPulled] = useState<number | null>(null);
  const pullRef = useRef<Pull | null>(null);
  const at = (event: PointerEvent, { startY, scale }: Pull) => ({
    atMs: event.timeStamp,
    dy: (event.clientY - startY) / scale,
  });
  const share = detent === "half" ? "50%" : `100% - ${PAPER_TO_PRESS_PX}px`;
  return {
    raise: () => setDetent("full"),
    style: { height: `calc(${share} - ${pulled ?? 0}px)` },
    strip: {
      "data-ignore-swipe": "true",
      onPointerDown: (event) => {
        if ((event.target as Element).closest("button")) return;
        const strip = event.currentTarget;
        const pane = strip.closest("[data-zpr-part='content']")!.clientHeight;
        strip.setPointerCapture(event.pointerId);
        pullRef.current = {
          startY: event.clientY,
          scale: clientFrame(strip).scale,
          heights: { half: pane / 2, full: pane - PAPER_TO_PRESS_PX },
          samples: [{ atMs: event.timeStamp, dy: 0 }],
        };
      },
      onPointerMove: (event) => {
        if (!pullRef.current) return;
        const { heights, samples } = pullRef.current;
        const sample = at(event, pullRef.current);
        samples.push(sample);
        setPulled(
          dragOffset({
            detents: DETENTS,
            heights,
            from: detent,
            dy: sample.dy,
          }),
        );
      },
      onPointerUp: (event) => {
        if (!pullRef.current) return;
        const { heights, samples } = pullRef.current;
        const release = at(event, pullRef.current);
        pullRef.current = null;
        setPulled(null);
        const next = settle({
          detents: DETENTS,
          heights,
          from: detent,
          dy: release.dy,
          velocity: releaseVelocity(samples, release),
        });
        if (next === "closed") onClose();
        else setDetent(next);
      },
      onPointerCancel: () => {
        pullRef.current = null;
        setPulled(null);
      },
    },
  };
}
