import type { ReactNode } from "react";

import { cn } from "@zotlit/obsidian-kit/utils.ts";

/**
 * A status line of the citation popover. The popover's stylesheet shrinks the
 * popover to fit when a status is its only child, and it finds the status by
 * this class, not by `role` (policies/has-selectors.md).
 */
export function PopoverStatus({
  className,
  children,
  ...data
}: {
  readonly className?: string;
  readonly children: ReactNode;
} & Partial<Record<`data-${string}`, string>>) {
  return (
    <div
      className={cn("zt-citation-popover-status", className)}
      role="status"
      {...data}
    >
      {children}
    </div>
  );
}
