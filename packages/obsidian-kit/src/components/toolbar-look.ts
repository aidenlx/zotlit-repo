import { TOUCH_AREA } from "#touch.ts";
import { cn, lazyClasses } from "#utils.ts";

export const toolbarButtonLook = lazyClasses(() =>
  cn(
    "zt:inline-flex zt:min-w-0 zt:shrink-0 zt:items-center zt:gap-(--size-2-2) zt:overflow-hidden zt:p-(--size-2-2) zt:whitespace-nowrap",
    "zt:cursor-(--cursor) zt:rounded-(--button-radius) zt:text-sm zt:font-(--input-font-weight) zt:text-muted-foreground zt:[corner-shape:var(--button-corner-shape)]",
    "zt:hover:bg-muted zt:not-data-active:hover:text-foreground zt:data-open:bg-muted zt:not-data-active:data-open:text-foreground",
    "zt:data-active:text-(--icon-color-active) zt:data-active:hover:bg-accent zt:data-active:data-open:bg-accent",
    "zt:focus-visible:shadow-focus zt:focus-visible:outline-none",
    TOUCH_AREA(),
  ),
);
