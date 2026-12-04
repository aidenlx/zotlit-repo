import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { IconName } from "obsidian";
import type { ButtonHTMLAttributes, Ref } from "react";

import { Icon } from "./icon.tsx";

import { cn } from "#utils.ts";

const button = cva("zt:gap-1.5", {
  variants: {
    variant: {
      default: "",
      cta: "mod-cta",
      warning: "mod-warning",
      destructive: "mod-destructive",
    },
    loading: { true: "mod-loading" },
  },
  defaultVariants: { variant: "default" },
});

type ButtonVariants = VariantProps<typeof button>;

export interface ButtonProps
  extends
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type">,
    ButtonVariants {
  icon?: IconName;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant,
  loading,
  icon,
  className,
  children,
  ref,
  ...rest
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={cn(button({ variant, loading }), className)}
      aria-busy={loading || undefined}
    >
      {icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}
