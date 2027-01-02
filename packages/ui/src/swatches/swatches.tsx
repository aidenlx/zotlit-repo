import type {
  ComponentPropsWithoutRef,
  MouseEvent,
  PointerEvent,
  ReactNode,
} from "react";
import { useRef, useState } from "react";

import type { SwatchColor } from "./model.ts";
import { swatchAfterKey, swatchAt } from "./model.ts";

import { CHECKED, HIGHLIGHTED } from "#/states.ts";

export type { SwatchColor } from "./model.ts";

const SLOP_PX = 8;

type SwatchesProps = Pick<ComponentPropsWithoutRef<"div">, "className"> & {
  "aria-label": string;
  colors: readonly SwatchColor[];
  value: string | null;
  onPick: (value: string) => void;
  swatchProps?: {
    readonly className?: string;
    readonly [data: `data-${string}`]: string;
  };
  children?: (
    color: SwatchColor,
    state: { readonly checked: boolean; readonly pointed: boolean },
  ) => ReactNode;
};

interface Press {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly slides: boolean;
}

export function Swatches({
  colors,
  value,
  onPick,
  swatchProps,
  children,
  ...props
}: SwatchesProps) {
  const [pointed, setPointed] = useState<number | null>(null);
  const press = useRef<Press | null>(null);
  const slid = useRef(false);
  const chosen = colors.findIndex((color) => color.value === value);

  const swatchesIn = (row: HTMLElement) =>
    row.querySelectorAll<HTMLButtonElement>(":scope > button");
  const pressOf = ({ pointerId }: PointerEvent<HTMLElement>) =>
    press.current?.pointerId === pointerId ? press.current : null;
  const letGo = () => {
    press.current = null;
    setPointed(null);
  };
  const pick = (index: number | null) => {
    const color = index === null ? undefined : colors[index];
    if (color) onPick(color.value);
  };
  const under = (event: PointerEvent<HTMLElement>) =>
    swatchAt(
      Array.from(swatchesIn(event.currentTarget), (swatch) =>
        swatch.getBoundingClientRect(),
      ),
      event,
    );

  return (
    <div
      {...props}
      role="radiogroup"
      data-ignore-swipe="true"
      style={{ touchAction: "none" }}
      onKeyDown={(event) => {
        const { altKey, ctrlKey, metaKey, shiftKey } = event;
        if (altKey || ctrlKey || metaKey || shiftKey) return;
        const row = event.currentTarget;
        const swatches = swatchesIn(row);
        const next = swatchAfterKey(event.key, {
          from: Array.from(swatches).indexOf(event.target as HTMLButtonElement),
          count: swatches.length,
          direction: getComputedStyle(row).direction === "rtl" ? "rtl" : "ltr",
        });
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        swatches[next]?.focus();
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || press.current) return;
        slid.current = false;
        const { clientX: x, clientY: y, pointerId } = event;
        press.current = { pointerId, x, y, slides: false };
        setPointed(under(event));
      }}
      onPointerMove={(event) => {
        const pressed = pressOf(event);
        if (!pressed) return;
        if (!pressed.slides) {
          const { clientX, clientY } = event;
          if (Math.hypot(clientX - pressed.x, clientY - pressed.y) < SLOP_PX)
            return;
          press.current = { ...pressed, slides: true };
          slid.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        setPointed(under(event));
      }}
      onPointerUp={(event) => {
        const pressed = pressOf(event);
        if (!pressed) return;
        letGo();
        if (pressed.slides) pick(under(event));
      }}
      onPointerCancel={(event) => {
        if (pressOf(event)) letGo();
      }}
      onTouchEnd={(event) => {
        // The click of a slide would go to what the pick uncovers.
        if (slid.current && event.cancelable) event.preventDefault();
      }}
      onClick={(event: MouseEvent<HTMLElement>) => {
        const fromKeyboard = event.detail === 0;
        if (slid.current && !fromKeyboard) return;
        pick(
          Array.from(swatchesIn(event.currentTarget)).findIndex((swatch) =>
            swatch.contains(event.target as Node),
          ),
        );
      }}
    >
      {colors.map((color, index) => {
        const checked = index === chosen;
        return (
          <button
            {...swatchProps}
            key={color.value}
            type="button"
            role="radio"
            aria-label={color.name}
            aria-checked={checked}
            tabIndex={index === Math.max(chosen, 0) ? 0 : -1}
            {...{
              [CHECKED]: checked ? "" : undefined,
              [HIGHLIGHTED]: index === pointed ? "" : undefined,
            }}
          >
            {children?.(color, { checked, pointed: index === pointed })}
          </button>
        );
      })}
    </div>
  );
}
