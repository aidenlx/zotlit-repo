const TOUCH_ECHO_MS = 800;
const MOUSE_SLOP_PX = 1;

export interface InputKind {
  readonly kind: "finger" | "mouse";
  readonly mouseAt: { readonly x: number; readonly y: number } | null;
  readonly touchedAt: number;
}

type Pointed = Pick<
  PointerEvent,
  "pointerType" | "clientX" | "clientY" | "buttons" | "timeStamp"
> & {
  readonly type: "pointerdown" | "pointermove";
  readonly onControl: boolean;
  readonly stripOpen: boolean;
};

export const inputAt = (touchScreen: boolean): InputKind => ({
  kind: touchScreen ? "finger" : "mouse",
  mouseAt: null,
  touchedAt: -Infinity,
});

export function pointed(input: InputKind, event: Pointed): InputKind {
  const { type, pointerType, clientX: x, clientY: y, timeStamp } = event;
  const keepsSize = event.onControl || event.stripOpen;
  if (pointerType !== "mouse") {
    const pressed = type === "pointerdown" && !keepsSize;
    return {
      ...input,
      kind: pressed ? "finger" : input.kind,
      touchedAt: timeStamp,
    };
  }
  if (
    type === "pointerdown" ||
    event.buttons !== 0 ||
    timeStamp - input.touchedAt < TOUCH_ECHO_MS
  )
    return input;
  const { mouseAt } = input;
  const moved =
    mouseAt !== null &&
    Math.hypot(x - mouseAt.x, y - mouseAt.y) > MOUSE_SLOP_PX;
  return {
    ...input,
    kind: moved && !keepsSize ? "mouse" : input.kind,
    mouseAt: { x, y },
  };
}
