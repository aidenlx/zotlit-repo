import type { FluentMessage } from "#lib/l10n.ts";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";

import { fluent } from "./fluent.ts";

const button = cva("", {
  variants: {
    variant: {
      default: "",
      cta: "zt-button-colored zt-button-cta",
      warning: "zt-button-colored zt-button-warning",
      destructive: "zt-button-colored zt-button-destructive",
    },
  },
  defaultVariants: { variant: "default" },
});

export interface ButtonProps extends VariantProps<typeof button> {
  label: FluentMessage;
  onClick: () => void;
  disabled?: boolean;
}

export function Button({ variant, label, onClick, disabled }: ButtonProps) {
  return (
    <button
      type="button"
      className={button({ variant })}
      disabled={disabled}
      onClick={onClick}
      {...fluent(label)}
    />
  );
}
