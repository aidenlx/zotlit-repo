import { ClickGuard } from "./click-guard.ts";

type Release = () => void;

interface HoldOptions {
  readonly signal: AbortSignal;
  readonly afterMs: number;
  readonly slopPx: number;
  readonly onHold: (pointerdown: PointerEvent) => Release;
}

export function watchTouchHold(
  element: HTMLElement,
  { signal, afterMs, slopPx, onHold }: HoldOptions,
): void {
  const guard = new ClickGuard(element, signal);
  let press: AbortController | null = null;
  let release: Release | null = null;
  const end = () => {
    press?.abort();
    press = null;
    release?.();
    release = null;
  };
  const begin = (down: PointerEvent) => {
    end();
    if (down.pointerType === "mouse" || !down.isPrimary) return;
    const document = element.ownerDocument;
    const window = document.defaultView!;
    press = new AbortController();
    const options = { capture: true, signal: press.signal };
    const timer = window.setTimeout(() => {
      guard.swallowClickOfPress();
      release = onHold(down);
    }, afterMs);
    press.signal.addEventListener("abort", () => window.clearTimeout(timer));
    document.addEventListener(
      "pointermove",
      ({ pointerId, clientX, clientY }) => {
        if (release || pointerId !== down.pointerId) return;
        const dx = clientX - down.clientX;
        const dy = clientY - down.clientY;
        if (Math.hypot(dx, dy) > slopPx) end();
      },
      options,
    );
    for (const type of ["pointerup", "pointercancel"] as const)
      document.addEventListener(
        type,
        ({ pointerId }) => {
          if (pointerId === down.pointerId) end();
        },
        options,
      );
  };
  element.addEventListener("pointerdown", begin, { signal });
  // Android opens a menu of the system for a finger that rests.
  element.addEventListener(
    "contextmenu",
    (event) => {
      if (press) event.preventDefault();
    },
    { signal },
  );
  signal.addEventListener("abort", end);
}
