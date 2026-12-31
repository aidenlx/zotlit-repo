import { cn, lazyClasses } from "@zotlit/plugin-kernel/tw.ts";

export const FILTER_CHIP_CLASS = lazyClasses(() =>
  cn(
    "zt:cursor-(--cursor) zt:rounded-(--radius-l) zt:border-(length:--border-width) zt:border-(--background-modifier-border) zt:px-(--size-4-2) zt:py-(--size-2-1) zt:text-(length:--font-ui-smaller) zt:text-muted-foreground zt:outline-hidden zt:group-data-mobile/root:inline-flex zt:group-data-mobile/root:min-h-(--touch-size-xs) zt:tablet:min-h-(--zt-chip-height) zt:group-data-mobile/root:items-center zt:hover:bg-(--background-modifier-hover) zt:hover:text-(--text-normal) zt:focus-visible:shadow-focus zt:aria-pressed:border-(--interactive-accent) zt:aria-pressed:bg-(--interactive-accent) zt:aria-pressed:text-(--text-on-accent) zt:aria-pressed:hover:bg-(--interactive-accent-hover) zt:aria-pressed:hover:text-(--text-on-accent)",
  ),
);

export const TAG_CHIP_CLASS = lazyClasses(() =>
  cn(FILTER_CHIP_CLASS(), "zt:max-w-full zt:[overflow-wrap:anywhere]"),
);

export const FILTER_CHIP_LINE_CLASS = lazyClasses(() =>
  cn(
    "zt:h-[calc(1lh+2*var(--size-2-1)+2*var(--border-width))] zt:text-(length:--font-ui-smaller) zt:group-data-mobile/root:h-(--touch-size-xs) zt:tablet:h-(--zt-chip-height)",
  ),
);
