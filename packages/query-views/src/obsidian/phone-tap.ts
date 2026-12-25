import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";

/** On a phone, a part that draws smaller than the touch size takes a tap area of that size: an ::after that grows above and below it. The part needs a containing block and no overflow clip. */
export const PHONE_TAP = lazyClasses(() =>
  cn(
    "zt:[.is-phone_&]:after:absolute zt:[.is-phone_&]:after:inset-x-0 zt:[.is-phone_&]:after:inset-y-[min(0px,calc((100%-var(--touch-size-s))/2))] zt:[.is-phone_&]:after:content-['']",
  ),
);
