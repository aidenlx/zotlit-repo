import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { ButtonHTMLAttributes, Ref } from "react";

import { toolbarButtonLook } from "./toolbar-look.ts";

import { cn, lazyClasses } from "#utils.ts";
import "./ghost-button.css";

export const ghostButton = lazyClasses(() =>
  cva("zt-ghost-button", {
    variants: {
      variant: {
        toolbar: toolbarButtonLook(),
        link: "zt:inline-flex zt:cursor-(--cursor) zt:items-center zt:gap-0.5 zt:rounded-(--radius-s) zt:text-(length:--font-ui-small) zt:text-(--text-accent) zt:outline-hidden zt:hover:underline zt:focus-visible:shadow-focus",
        heading:
          "zt:flex zt:max-w-full zt:min-w-0 zt:cursor-(--cursor) zt:items-baseline zt:gap-(--size-4-1) zt:rounded-(--clickable-icon-radius) zt:px-(--size-2-2) zt:text-(length:--font-smaller) zt:leading-7.5 zt:font-(--font-semibold) zt:text-(--text-normal) zt:hover:bg-(--background-modifier-hover) zt:focus-visible:shadow-focus zt:focus-visible:outline-none",
      },
    },
    defaultVariants: { variant: "toolbar" },
  }),
);

export interface GhostButtonProps
  extends
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type">,
    VariantProps<ReturnType<typeof ghostButton>> {
  active?: boolean;
  open?: boolean;
  hook?: string;
  ref?: Ref<HTMLButtonElement>;
}

export function GhostButton({
  variant,
  active,
  open,
  hook,
  className,
  ref,
  ...rest
}: GhostButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      data-active={active ? "" : undefined}
      data-open={open ? "" : undefined}
      {...rest}
      className={cn(ghostButton()({ variant }), hook, className)}
    />
  );
}
