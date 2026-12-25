import { cn, lazyClasses } from "@zotlit/plugin-kernel/tw.ts";

export const TOUCH_TARGET_CLASS = lazyClasses(() =>
  cn(
    "zt:group-data-mobile/root:min-h-(--touch-size-m) zt:group-data-mobile/root:min-w-(--touch-size-m)",
  ),
);
