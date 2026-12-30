import type { ComponentPropsWithoutRef } from "react";
import { useRef, useState } from "react";

import { clampSplit, unclampedSplitAfterKey } from "./model.ts";

import { ORIENTATION } from "#/states.ts";

export interface SplitMeasure {
  /** The `clientX` at which the value is 0. */
  readonly zeroX: number;
  readonly max: number;
}

type SplitHandleProps = Pick<ComponentPropsWithoutRef<"div">, "className"> & {
  "aria-label": string;
  value: number;
  min: number;
  step: number;
  measure: (handle: HTMLElement) => SplitMeasure;
  onValueChange: (value: number) => void;
  onValueCommitted: (value: number) => void;
};

const VERTICAL = {
  "aria-orientation": "vertical",
  [ORIENTATION]: "vertical",
} as const;

export function SplitHandle({
  value,
  min,
  step,
  measure,
  onValueChange,
  onValueCommitted,
  ...props
}: SplitHandleProps) {
  const [shownMax, setShownMax] = useState<number>();
  const drag = useRef<(SplitMeasure & { value: number | null }) | null>(null);
  const readMax = (handle: HTMLElement) => {
    const max = clampSplit(Infinity, { min, max: measure(handle).max });
    setShownMax(max);
    return max;
  };
  const endDrag = () => {
    const dragged = drag.current?.value ?? null;
    drag.current = null;
    if (dragged !== null) onValueCommitted(dragged);
  };
  return (
    <div
      {...props}
      {...VERTICAL}
      role="separator"
      tabIndex={0}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={shownMax}
      onFocus={(event) => readMax(event.currentTarget)}
      onKeyDown={(event) => {
        const handle = event.currentTarget;
        const next = unclampedSplitAfterKey(event.key, {
          value,
          step,
          direction:
            getComputedStyle(handle).direction === "rtl" ? "rtl" : "ltr",
        });
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        onValueCommitted(clampSplit(next, { min, max: readMax(handle) }));
      }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { ...measure(event.currentTarget), value: null };
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const { zeroX, max } = drag.current;
        const dragged = clampSplit(event.clientX - zeroX, { min, max });
        drag.current.value = dragged;
        onValueChange(dragged);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    />
  );
}
