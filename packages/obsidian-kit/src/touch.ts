import { cn, lazyClasses } from "#utils.ts";

/** An invisible tap area above and below the control, not beside it. An ancestor that clips the control also clips the area. */
export const TOUCH_AREA = lazyClasses(() =>
  cn(
    "zt:tablet:relative zt:tablet:overflow-visible zt:tablet:after:absolute zt:tablet:after:inset-x-0 zt:tablet:after:inset-y-[min(0px,calc((100%-var(--touch-size-m))/2))] zt:tablet:after:content-['']",
  ),
);

export const TOUCH_BOX = lazyClasses(() =>
  cn(
    "zt:tablet:min-h-(--touch-size-m) zt:tablet:min-w-(--touch-size-m) zt:tablet:justify-center",
  ),
);

export const TOUCH_BOX_NARROW = lazyClasses(() =>
  cn("zt:tablet:min-h-(--touch-size-m) zt:tablet:min-w-9"),
);

export const TOUCH_MARK = lazyClasses(() =>
  cn("zt:tablet:-m-(--size-4-2) zt:tablet:p-(--size-4-2)"),
);
