import { ClickGuard } from "./click-guard.ts";

const MOUSE_SLOP_PX = 4;
const FINGER_SLOP_PX = 8;

export interface PullAt {
  readonly clientX: number;
  readonly clientY: number;
  readonly fromPressX: number;
  readonly fromPressY: number;
}

type PullOutcome = "dropped" | "cancelled";

interface PullOptions {
  readonly signal: AbortSignal;
  readonly startsOn: (pressed: Element) => boolean;
  readonly onPull: (at: PullAt) => void;
  readonly onEnd: (outcome: PullOutcome) => void;
}

export interface Pull {
  cancel(): void;
}

/** `element` needs a `touch-action` that leaves the touch to the page. */
export function watchPull(
  element: HTMLElement,
  { signal, startsOn, onPull, onEnd }: PullOptions,
): Pull {
  const guard = new ClickGuard(element, signal);
  let press: AbortController | null = null;
  let pulls = false;
  const end = (outcome: PullOutcome) => {
    press?.abort();
    press = null;
    if (!pulls) return;
    pulls = false;
    onEnd(outcome);
  };
  const begin = (down: PointerEvent) => {
    if (!down.isPrimary) return;
    end("cancelled");
    if (down.button !== 0 || !startsOn(down.target as Element)) return;
    const slop = down.pointerType === "mouse" ? MOUSE_SLOP_PX : FINGER_SLOP_PX;
    press = new AbortController();
    const document = element.ownerDocument;
    const options = { capture: true, signal: press.signal };
    document.addEventListener(
      "pointermove",
      ({ pointerId, clientX, clientY }) => {
        if (pointerId !== down.pointerId) return;
        const fromPressX = clientX - down.clientX;
        const fromPressY = clientY - down.clientY;
        if (!pulls) {
          if (Math.hypot(fromPressX, fromPressY) < slop) return;
          pulls = true;
          guard.swallowClickOfPress();
          // The pointer leaves the button under it, and takes its tooltip away.
          element.setPointerCapture(pointerId);
        }
        onPull({ clientX, clientY, fromPressX, fromPressY });
      },
      options,
    );
    for (const type of ["pointerup", "pointercancel"] as const)
      document.addEventListener(
        type,
        ({ pointerId }) => {
          if (pointerId === down.pointerId)
            end(type === "pointerup" ? "dropped" : "cancelled");
        },
        options,
      );
  };
  element.addEventListener("pointerdown", begin, { signal });
  signal.addEventListener("abort", () => end("cancelled"));
  return { cancel: () => end("cancelled") };
}
