import type { Grip } from "#/progress-line/model.ts";
import type { ComponentPropsWithoutRef, PointerEvent, RefObject } from "react";
import { useRef, useState } from "react";

import type { SliderRange } from "./model.ts";
import { valueAfterKey, valueAt } from "./model.ts";

import { gripOf, progressAt } from "#/progress-line/model.ts";
import { DRAGGING } from "#/states.ts";

type SliderProps = Pick<
  ComponentPropsWithoutRef<"div">,
  "className" | "children"
> & {
  "aria-label": string;
  value: number;
  range: SliderRange;
  valueText: string;
  thumb: RefObject<HTMLElement | null>;
  onValueChange: (value: number) => void;
  onValueCommitted: (value: number) => void;
};

interface Pull {
  readonly pointerId: number;
  readonly grip: Grip;
  readonly valueBefore: number;
  value: number;
}

const directionOf = (track: HTMLElement) =>
  getComputedStyle(track).direction === "rtl" ? "rtl" : "ltr";

export function Slider({
  value,
  range,
  valueText,
  thumb,
  onValueChange,
  onValueCommitted,
  children,
  ...props
}: SliderProps) {
  const [held, setHeld] = useState(false);
  const pull = useRef<Pull | null>(null);

  const fromStart = (track: HTMLElement, clientX: number) => {
    const { left, right } = track.getBoundingClientRect();
    return directionOf(track) === "rtl" ? right - clientX : clientX - left;
  };
  const gripAt = ({ currentTarget, clientX }: PointerEvent<HTMLElement>) => {
    const seen = thumb.current!.getBoundingClientRect();
    return gripOf({
      pointer: fromStart(currentTarget, clientX),
      track: currentTarget.getBoundingClientRect().width,
      thumb: {
        start: Math.min(
          fromStart(currentTarget, seen.left),
          fromStart(currentTarget, seen.right),
        ),
        length: seen.width,
      },
    });
  };
  const follow = (
    { currentTarget, clientX }: PointerEvent<HTMLElement>,
    now: Pull,
  ) => {
    const progress = progressAt(fromStart(currentTarget, clientX), now.grip);
    const next = valueAt(progress, range);
    if (next === now.value) return;
    now.value = next;
    onValueChange(next);
  };
  const pullBy = ({ pointerId }: PointerEvent<HTMLElement>) =>
    pull.current?.pointerId === pointerId ? pull.current : null;
  const release = (event: PointerEvent<HTMLElement>) => {
    const now = pullBy(event);
    if (!now) return;
    pull.current = null;
    setHeld(false);
    if (now.value !== now.valueBefore) onValueCommitted(now.value);
  };

  return (
    <div
      {...props}
      {...{ [DRAGGING]: held ? "" : undefined }}
      role="slider"
      tabIndex={0}
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      aria-valuenow={value}
      aria-valuetext={valueText}
      data-ignore-swipe="true"
      style={{ touchAction: "none" }}
      onKeyDown={(event) => {
        const { altKey, ctrlKey, metaKey, shiftKey } = event;
        if (altKey || ctrlKey || metaKey || shiftKey) return;
        const next = valueAfterKey(event.key, {
          value,
          range,
          direction: directionOf(event.currentTarget),
        });
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        if (next === value) return;
        onValueChange(next);
        onValueCommitted(next);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || pull.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const { pointerId } = event;
        pull.current = {
          pointerId,
          grip: gripAt(event),
          valueBefore: value,
          value,
        };
        setHeld(true);
        follow(event, pull.current);
      }}
      onPointerMove={(event) => {
        const now = pullBy(event);
        if (now) follow(event, now);
      }}
      onPointerUp={release}
      onPointerCancel={release}
    >
      {children}
    </div>
  );
}
