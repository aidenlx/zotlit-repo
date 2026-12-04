import { Button as ButtonPrimitive } from "@base-ui/react/button";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";

import { cn } from "#lib/cn.ts";

export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 border border-transparent transition-[background-color,box-shadow,scale] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-ring motion-safe:active:scale-96 disabled:cursor-default disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "bg-fd-primary text-fd-primary-foreground hover:bg-fd-primary/90",
        ink: "bg-fd-foreground text-fd-background hover:bg-fd-foreground/90",
        secondary:
          "bg-fd-card text-fd-foreground shadow-ring hover:shadow-ring-hover",
        "secondary-on-card":
          "bg-fd-background text-fd-foreground shadow-ring hover:shadow-ring-hover",
        outline:
          "border-fd-border bg-fd-card hover:bg-fd-muted aria-expanded:bg-fd-muted",
        ghost: "hover:bg-fd-muted aria-expanded:bg-fd-muted",
      },
      size: {
        default:
          "min-h-11 rounded-control px-5 py-2.5 text-meta leading-meta font-semibold",
        sm: "min-h-9 rounded-md px-2.5 py-1.5 text-sm font-medium",
        icon: "size-9 rounded-full",
        "icon-sm": "size-8 rounded-md [&_svg]:size-3.5",
        float:
          "h-12 min-w-12 justify-start gap-0 rounded-full px-3.25 shadow-lg [&_svg]:size-5",
      },
    },
    defaultVariants: { variant: "primary", size: "default" },
  },
);

export function Button({
  className,
  variant,
  size,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}
