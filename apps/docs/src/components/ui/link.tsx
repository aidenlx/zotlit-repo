import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "#lib/cn.ts";

export const linkVariants = cva(
  "rounded-sm text-fd-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-ring",
  {
    variants: {
      variant: {
        text: "underline decoration-fd-primary/40 underline-offset-4 transition-[text-decoration-color] hover:decoration-fd-primary",
        action:
          "inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline",
        row: "flex min-h-11 items-center gap-2.5 rounded-control px-3 py-2.5 text-sm font-medium text-fd-foreground transition-colors hover:bg-fd-accent focus-visible:-outline-offset-2",
      },
    },
    defaultVariants: { variant: "text" },
  },
);

export function TextLink({
  className,
  variant,
  ...props
}: ComponentProps<"a"> & VariantProps<typeof linkVariants>) {
  return (
    <a
      data-slot="link"
      className={cn(linkVariants({ variant }), className)}
      {...props}
    />
  );
}
