import type { ComponentPropsWithoutRef } from "react";
import { useRef, useState } from "react";

import type { SplitDirection } from "./model.ts";
import { clampSplit, splitAt, unclampedSplitAfterKey } from "./model.ts";

import { ORIENTATION } from "#/states.ts";

export interface SplitMeasure {
  /** The `clientX` at which the value is 0: the edge where the line of text starts. */
  readonly zeroX: number;
  readonly scale: number;
  readonly max: number;
}

type SplitHandleProps = Pick<ComponentPropsWithoutRef<"div">, "className"> & {
  "aria-label": string;
  value: number;
  min: number;
  step: number;
  doublePressValue: number;
  measure: (handle: HTMLElement) => SplitMeasure;
  /** `null`: the pull was taken back. */
  onValueChange: (value: number | null) => void;
  onValueCommitted: (value: number) => void;
  /** For the Escape key of the owner. `null`: the pull ended. */
  onPull: (takeBack: (() => void) | null) => void;
};

interface Pull extends SplitMeasure {
  readonly direction: SplitDirection;
  value: number | null;
}

const directionOf = (handle: HTMLElement): SplitDirection =>
  getComputedStyle(handle).direction === "rtl" ? "rtl" : "ltr";

const VERTICAL = {
  "aria-orientation": "vertical",
  [ORIENTATION]: "vertical",
} as const;

export function SplitHandle({
  value,
  min,
  step,
  doublePressValue,
  measure,
  onValueChange,
  onValueCommitted,
  onPull,
  ...props
}: SplitHandleProps) {
  const [shownMax, setShownMax] = useState<number>();
  const pull = useRef<Pull | null>(null);
  const readMax = (handle: HTMLElement) => {
    const max = clampSplit(Infinity, { min, max: measure(handle).max });
    setShownMax(max);
    return max;
  };
  const commit = (handle: HTMLElement, next: number) =>
    onValueCommitted(clampSplit(next, { min, max: readMax(handle) }));
  const end = () => {
    if (!pull.current) return null;
    const { value: pulled } = pull.current;
    pull.current = null;
    onPull(null);
    return pulled;
  };
  const release = () => {
    const pulled = end();
    if (pulled !== null) onValueCommitted(pulled);
  };
  return (
    <div
      {...props}
      {...VERTICAL}
      role="separator"
      tabIndex={0}
      aria-valuenow={Math.min(value, shownMax ?? value)}
      aria-valuemin={min}
      aria-valuemax={shownMax}
      onFocus={(event) => readMax(event.currentTarget)}
      onKeyDown={(event) => {
        const handle = event.currentTarget;
        const next = unclampedSplitAfterKey(event.key, {
          value: clampSplit(value, { min, max: measure(handle).max }),
          step,
          direction: directionOf(handle),
        });
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        commit(handle, next);
      }}
      onDoubleClick={(event) => commit(event.currentTarget, doublePressValue)}
      onPointerDown={(event) => {
        event.preventDefault();
        const handle = event.currentTarget;
        handle.setPointerCapture(event.pointerId);
        pull.current = {
          ...measure(handle),
          direction: directionOf(handle),
          value: null,
        };
        onPull(() => {
          if (end() !== null) onValueChange(null);
        });
      }}
      onPointerMove={(event) => {
        if (!pull.current) return;
        const { max } = pull.current;
        const pulled = clampSplit(
          splitAt(event.clientX, pull.current) / pull.current.scale,
          {
            min,
            max,
          },
        );
        pull.current.value = pulled;
        onValueChange(pulled);
      }}
      onPointerUp={release}
      onPointerCancel={release}
    />
  );
}
