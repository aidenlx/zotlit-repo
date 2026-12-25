import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { HTMLAttributes, ReactNode } from "react";

import { cn, lazyClasses } from "#utils.ts";

export const field = cva("zt:flex zt:min-w-0 zt:gap-(--size-2-2)", {
  variants: {
    layout: {
      stacked: "zt:flex-col",
      inline: "zt:items-center zt:justify-between",
    },
  },
  defaultVariants: { layout: "stacked" },
});

export const fieldCaption = lazyClasses(() =>
  cn("zt:flex zt:min-w-0 zt:flex-col zt:gap-0.5"),
);
export const fieldLabel = lazyClasses(() => cn("zt:text-foreground"));
export const fieldMessage = cva("zt:text-xs", {
  variants: {
    error: {
      true: "zt:text-(--text-error)",
      false: "zt:text-muted-foreground",
    },
  },
  defaultVariants: { error: false },
});
export const fieldControl = lazyClasses(() =>
  cn(
    "zt:flex zt:min-h-(--input-height) zt:items-center zt:*:min-w-0 zt:*:flex-1",
  ),
);

export interface FieldProps
  extends
    Omit<HTMLAttributes<HTMLElement>, "children">,
    VariantProps<typeof field> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  labelId?: string;
  after?: ReactNode;
  children: ReactNode;
}

export function Field({
  layout,
  label,
  hint,
  error,
  labelId,
  after,
  className,
  children,
  ...rest
}: FieldProps) {
  const message =
    error != null && error !== false && error !== "" ? error : hint;
  const inline = layout === "inline";
  const Root = inline ? "div" : "label";
  return (
    <Root {...rest} className={cn(field({ layout }), className)}>
      <span className={fieldCaption()}>
        <span id={labelId} className={fieldLabel()}>
          {label}
        </span>
        {message != null && message !== false && message !== "" && (
          <span className={fieldMessage({ error: Boolean(error) })}>
            {message}
          </span>
        )}
      </span>
      {inline ? children : <span className={fieldControl()}>{children}</span>}
      {after}
    </Root>
  );
}
