/** @jsxImportSource preact */
import type { ReaderColor } from "#/core/extensions/contribution.ts";
import type { JSX } from "preact";

import { Swatches } from "@zotlit/ui/swatches.ts";

import { Icon } from "./controls.tsx";

export function ColorSwatches(props: {
  readonly label: string;
  readonly part: string;
  readonly colors: readonly ReaderColor[];
  readonly value: string | null;
  readonly onPick: (color: ReaderColor) => void;
}): JSX.Element {
  const { colors, onPick } = props;
  return (
    <div data-zpr-part={props.part} className="zpr:flex zpr:min-w-0 zpr:flex-1">
      <Swatches
        aria-label={props.label}
        colors={colors}
        value={props.value}
        onPick={(value) => onPick(colors.find((one) => one.value === value)!)}
        className="zpr:flex zpr:min-w-0 zpr:flex-1 zpr:flex-wrap"
        swatchProps={{
          "data-zpr-control": "",
          className:
            "zpr:group/swatch zpr:relative zpr:min-h-8 zpr:min-w-8 zpr:flex-1 zpr:finger:min-h-11 zpr:finger:min-w-[44px] zpr:finger:@max-[352px]/colors:basis-1/4",
        }}
      >
        {(color, { checked, pointed }) => (
          <>
            <span
              style={{ "--zpr-swatch": color.value }}
              className="zpr:absolute zpr:top-1/2 zpr:left-1/2 zpr:flex zpr:size-6 zpr:-translate-1/2 zpr:items-center zpr:justify-center zpr:rounded-sm zpr:bg-(--zpr-swatch) zpr:text-(--zpr-on-swatch) zpr:ring-chosen zpr:group-data-highlighted/swatch:size-8 zpr:group-data-checked/swatch:ring-2 zpr:finger:size-9 zpr:finger:group-data-highlighted/swatch:size-11"
            >
              {checked && <Icon name="lucide-check" />}
            </span>
            {pointed && (
              <span
                aria-hidden="true"
                className="zpr:pointer-events-none zpr:absolute zpr:bottom-full zpr:left-1/2 zpr:z-20 zpr:mb-2 zpr:w-max zpr:-translate-x-1/2 zpr:rounded-md zpr:border zpr:border-border zpr:bg-pop zpr:px-2 zpr:py-1 zpr:text-sm zpr:text-foreground zpr:shadow-md zpr:group-first/swatch:left-0 zpr:group-first/swatch:translate-x-0 zpr:group-last/swatch:right-0 zpr:group-last/swatch:left-auto zpr:group-last/swatch:translate-x-0"
              >
                {color.name}
              </span>
            )}
          </>
        )}
      </Swatches>
    </div>
  );
}
