import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { HTMLAttributes, ReactNode, Ref } from "react";

import { useUniqueId } from "@zotlit/ui";

import { cn, lazyClasses } from "#utils.ts";

export const paneState = lazyClasses(() =>
  cn(
    "zt:flex zt:min-h-0 zt:flex-1 zt:flex-col zt:items-center-safe zt:justify-center-safe zt:overflow-y-auto",
  ),
);

export const paneMessage = cva("zt:flex zt:min-w-0 zt:flex-col", {
  variants: {
    size: {
      default: "pane-empty zt:gap-(--size-4-1)",
      compact: "zt:gap-(--size-2-2) zt:p-(--size-4-4) zt:text-sm zt:text-faint",
    },
    align: {
      center: "zt:items-center zt:text-center",
      start: "zt:items-start zt:text-start",
    },
  },
  defaultVariants: { size: "default", align: "center" },
});

export const paneMessageTitle = cva("zt:m-0", {
  variants: {
    size: {
      default:
        "zt:text-(length:--font-ui-medium) zt:font-(--font-semibold) zt:text-muted-foreground",
      compact: "zt:font-medium zt:text-muted-foreground",
    },
  },
  defaultVariants: { size: "default" },
});

export const paneMessageDescription = cva("zt:m-0 zt:text-balance", {
  variants: {
    size: {
      default: "",
      compact: "zt:text-xs",
    },
  },
  defaultVariants: { size: "default" },
});

export const paneMessageActions = cva(
  "zt:flex zt:flex-wrap zt:gap-(--size-4-2)",
  {
    variants: {
      size: {
        default: "zt:mt-(--size-4-4)",
        compact: "zt:mt-(--size-4-2)",
      },
      align: {
        center: "zt:justify-center",
        start: "zt:justify-start",
      },
    },
    defaultVariants: { size: "default", align: "center" },
  },
);

export interface PaneMessageProps
  extends
    Omit<HTMLAttributes<HTMLElement>, "title">,
    VariantProps<typeof paneMessage> {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  ref?: Ref<HTMLElement>;
}

export function PaneMessage({
  size,
  align,
  title,
  description,
  actions,
  className,
  children,
  ref,
  ...rest
}: PaneMessageProps) {
  const titleId = useUniqueId();
  const titled = title !== undefined;
  const Root = titled ? "section" : "div";
  return (
    <Root
      ref={ref as Ref<HTMLDivElement>}
      aria-labelledby={titled ? titleId : undefined}
      {...rest}
      className={cn(paneMessage({ size, align }), className)}
    >
      {titled && (
        <div
          id={titleId}
          role="heading"
          aria-level={2}
          className={paneMessageTitle({ size })}
        >
          {title}
        </div>
      )}
      {description !== undefined && (
        <p className={paneMessageDescription({ size })}>{description}</p>
      )}
      {children}
      {actions !== undefined && actions !== null && actions !== false && (
        <div className={paneMessageActions({ size, align })}>{actions}</div>
      )}
    </Root>
  );
}

export interface PaneStateProps extends PaneMessageProps {
  children?: ReactNode;
}

export function PaneState(props: PaneStateProps) {
  const message =
    props.title !== undefined ||
    props.description !== undefined ||
    props.actions !== undefined;
  return (
    <div data-pane-state="" className={paneState()}>
      {message ? <PaneMessage {...props} /> : props.children}
    </div>
  );
}
