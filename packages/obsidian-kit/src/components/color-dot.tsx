import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { CSSProperties, HTMLAttributes, Ref } from "react";

import { cn } from "#utils.ts";

export const colorDot = cva(
  "zt:inline-block zt:ring-1 zt:ring-foreground/10 zt:ring-inset",
  {
    variants: {
      variant: {
        dot: "zt:rounded-full",
        swatch: "zt:rounded-xs",
      },
      size: { sm: "zt:size-2.5", md: "zt:size-3" },
      channel: {
        swatch: "zt:bg-(--zt-swatch-color)",
        annot: "zt:bg-(--zt-annot-color)",
        value: "zt:bg-(--zt-swatch)",
      },
    },
    defaultVariants: { variant: "dot", size: "sm", channel: "annot" },
  },
);

export interface ColorDotProps
  extends
    Omit<HTMLAttributes<HTMLSpanElement>, "style" | "color" | "children">,
    VariantProps<typeof colorDot> {
  color?: string;
  ref?: Ref<HTMLSpanElement>;
}

export function ColorDot({
  variant,
  size,
  channel,
  color,
  className,
  ref,
  ...rest
}: ColorDotProps) {
  return (
    <span
      ref={ref}
      {...rest}
      className={cn(colorDot({ variant, size, channel }), className)}
      style={
        color === undefined
          ? undefined
          : channel === "swatch"
            ? ({ "--zt-swatch-color": color } as CSSProperties)
            : channel === "value"
              ? ({ "--zt-swatch": color } as CSSProperties)
              : ({ "--zt-annot-color": color } as CSSProperties)
      }
    />
  );
}
