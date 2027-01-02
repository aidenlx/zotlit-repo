import type {
  ComponentPropsWithoutRef,
  MouseEvent,
  PointerEvent,
  RefObject,
} from "react";
import { useRef, useState } from "react";

import type { Grip, Orientation, ProgressStep } from "./model.ts";
import { gripOf, progressAt, stepAfterKey } from "./model.ts";

import { DRAGGING, ORIENTATION } from "#/states.ts";

const SLOP_PX = 6;
const TAP_SLOP_PX = 10;

type ProgressLineProps = Pick<
  ComponentPropsWithoutRef<"div">,
  "className" | "children"
> & {
  "aria-label": string;
  orientation: Orientation;
  value: number;
  max: number;
  valueText: string;
  /** With none, the line goes to the pointer itself. */
  thumb?: RefObject<HTMLElement | null>;
  /** From 0 at the start to 1 at the end. */
  onSlide: (progress: number, gesture: "tap" | "slide") => void;
  onStep: (step: ProgressStep) => void;
  onHeldChange?: (held: boolean) => void;
};

interface Hold {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly grip: Grip;
  readonly phase: "tap" | "stray" | "slide";
}

function pointerOn(
  line: HTMLElement,
  { clientX, clientY }: { readonly clientX: number; readonly clientY: number },
  orientation: Orientation,
): number {
  const box = line.getBoundingClientRect();
  if (orientation === "vertical") return clientY - box.top;
  return getComputedStyle(line).direction === "rtl"
    ? box.right - clientX
    : clientX - box.left;
}

export function ProgressLine({
  orientation,
  value,
  max,
  valueText,
  thumb,
  onSlide,
  onStep,
  onHeldChange,
  children,
  ...props
}: ProgressLineProps) {
  const [held, setHeld] = useState(false);
  const hold = useRef<Hold | null>(null);
  const tap = useRef<Hold | null>(null);
  const vertical = orientation === "vertical";

  const changeHeld = (next: boolean) => {
    if (held === next) return;
    setHeld(next);
    onHeldChange?.(next);
  };
  const slide = (
    event: MouseEvent<HTMLElement>,
    { grip }: Hold,
    gesture: "tap" | "slide" = "slide",
  ) =>
    onSlide(
      progressAt(pointerOn(event.currentTarget, event, orientation), grip),
      gesture,
    );
  const pressBy = ({ pointerId }: PointerEvent<HTMLElement>) =>
    hold.current?.pointerId === pointerId ? hold.current : null;
  const letGo = () => {
    hold.current = null;
    changeHeld(false);
  };
  const gripAt = (event: PointerEvent<HTMLElement>): Grip => {
    const line = event.currentTarget;
    const box = line.getBoundingClientRect();
    const seen = thumb?.current?.getBoundingClientRect();
    return gripOf({
      pointer: pointerOn(line, event, orientation),
      track: vertical ? box.height : box.width,
      thumb: seen
        ? { start: seen.top - box.top, length: seen.height }
        : { start: 0, length: 0 },
    });
  };

  return (
    <div
      {...props}
      {...{
        [ORIENTATION]: orientation,
        [DRAGGING]: held ? "" : undefined,
      }}
      role="slider"
      tabIndex={0}
      aria-orientation={orientation}
      aria-valuemin={1}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={valueText}
      style={{ touchAction: "none" }}
      onKeyDown={(event) => {
        const { altKey, ctrlKey, metaKey, shiftKey } = event;
        if (altKey || ctrlKey || metaKey || shiftKey) return;
        const { direction } = getComputedStyle(event.currentTarget);
        const step = stepAfterKey(
          event.key,
          direction === "rtl" ? "rtl" : "ltr",
        );
        if (step === null) return;
        event.preventDefault();
        event.stopPropagation();
        onStep(step);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || hold.current) return;
        tap.current = null;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const { clientX: x, clientY: y, pointerId } = event;
        const grip = gripAt(event);
        const phase = vertical ? "slide" : "tap";
        const pressed: Hold = { pointerId, x, y, grip, phase };
        hold.current = pressed;
        if (!vertical) return;
        changeHeld(true);
        slide(event, pressed);
      }}
      onPointerMove={(event) => {
        const pressed = pressBy(event);
        if (!pressed) return;
        if (pressed.phase !== "slide") {
          const along = Math.abs(event.clientX - pressed.x);
          const across = Math.abs(event.clientY - pressed.y);
          if (along < SLOP_PX || along < across) {
            if (Math.hypot(along, across) > TAP_SLOP_PX)
              hold.current = { ...pressed, phase: "stray" };
            return;
          }
          hold.current = { ...pressed, phase: "slide" };
          changeHeld(true);
        }
        slide(event, pressed);
      }}
      onPointerUp={(event) => {
        const pressed = pressBy(event);
        if (!pressed) return;
        letGo();
        if (pressed.phase === "tap") tap.current = pressed;
      }}
      onClick={(event) => {
        if (tap.current) slide(event, tap.current, "tap");
        tap.current = null;
      }}
      onPointerCancel={(event) => {
        if (pressBy(event)) letGo();
      }}
    >
      {children}
    </div>
  );
}
