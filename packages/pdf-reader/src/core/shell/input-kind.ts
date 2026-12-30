/** In milliseconds. For this time after a touch, a browser can send mouse events of its own. */
const TOUCH_ECHO = 800;
/** In CSS pixels. */
const MOUSE_SLOP = 1;

export interface InputKind {
  /** What the user points with. A pen counts as a finger. */
  readonly kind: "finger" | "mouse";
  readonly mouseAt: { readonly x: number; readonly y: number } | null;
  /** The `timeStamp` of the last touch. */
  readonly touchedAt: number;
}

type Pointed = Pick<
  PointerEvent,
  "pointerType" | "clientX" | "clientY" | "buttons" | "timeStamp"
> & {
  readonly type: "pointerdown" | "pointermove";
  /** The pointer is over a control of the reader, or the steps of the chosen words are open. */
  readonly keepsSize: boolean;
};

export const inputAt = (touchScreen: boolean): InputKind => ({
  kind: touchScreen ? "finger" : "mouse",
  mouseAt: null,
  touchedAt: -Infinity,
});

/** Only a mouse that moves changes the kind to a mouse. No control changes its size under the pointer. */
export function pointed(input: InputKind, event: Pointed): InputKind {
  const { type, pointerType, clientX: x, clientY: y, timeStamp } = event;
  if (pointerType !== "mouse") {
    const pressed = type === "pointerdown" && !event.keepsSize;
    return {
      ...input,
      kind: pressed ? "finger" : input.kind,
      touchedAt: timeStamp,
    };
  }
  if (
    type === "pointerdown" ||
    event.buttons !== 0 ||
    timeStamp - input.touchedAt < TOUCH_ECHO
  )
    return input;
  const { mouseAt } = input;
  const moved =
    mouseAt !== null && Math.hypot(x - mouseAt.x, y - mouseAt.y) > MOUSE_SLOP;
  return {
    ...input,
    kind: moved && !event.keepsSize ? "mouse" : input.kind,
    mouseAt: { x, y },
  };
}
