import type { KeyboardEvent, ReactNode } from "react";

import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";

export const TEXT_ACTION_CLASS = lazyClasses(() =>
  cn(
    "zt:inline-flex zt:cursor-(--cursor) zt:items-center zt:gap-(--size-2-2) zt:rounded-(--radius-s) zt:text-(--text-accent) zt:outline-hidden zt:hover:text-(--text-accent-hover) zt:hover:underline zt:focus-visible:shadow-focus",
  ),
);

export function TextAction({
  onActivate,
  className,
  children,
  ...rest
}: {
  onActivate: () => void;
  className?: string;
  children: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <span
      {...rest}
      role="button"
      tabIndex={0}
      className={cn(TEXT_ACTION_CLASS(), className)}
      onClick={onActivate}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onActivate();
      }}
    >
      {children}
    </span>
  );
}
