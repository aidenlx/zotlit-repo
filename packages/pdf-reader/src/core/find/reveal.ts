import type { Sides } from "#/core/shell/free-area.ts";

import { clientFrame } from "#/core/viewer/client-frame.ts";

interface Extent {
  readonly from: number;
  readonly to: number;
}

const MARGIN_PX = { before: 48, after: 80 };
const VIEW_BEFORE_HIT = 1 / 3;

export function scrollToShow(hit: Extent, view: Extent): number {
  if (
    hit.from >= view.from + MARGIN_PX.before &&
    hit.to <= view.to - MARGIN_PX.after
  )
    return 0;
  return hit.from - view.from - (view.to - view.from) * VIEW_BEFORE_HIT;
}

export function bringIntoView(
  scroller: HTMLElement,
  element: Element,
  { paper: box, panel }: { paper: Sides; panel: Element | null },
): void {
  const { localX, localY } = clientFrame(scroller);
  const hit = element.getBoundingClientRect();
  const cover = panel?.getBoundingClientRect();
  const foldedHeight = panel?.firstElementChild?.clientHeight ?? 0;
  const left = scrollToShow(
    { from: localX(hit.left), to: localX(hit.right) },
    {
      from: localX(box.left) - MARGIN_PX.before,
      to: localX(box.right) + MARGIN_PX.after,
    },
  );
  const isUnderPanel =
    cover !== undefined &&
    localX(hit.left) - left < localX(cover.right) &&
    localX(hit.right) - left > localX(cover.left);
  const top = scrollToShow(
    { from: localY(hit.top), to: localY(hit.bottom) },
    {
      from: localY(box.top),
      to: isUnderPanel
        ? localY(cover.bottom) - foldedHeight
        : localY(box.bottom),
    },
  );
  if (left !== 0 || top !== 0)
    scroller.scrollBy({ left, top, behavior: "instant" });
  for (let outer = scroller.parentElement; outer; outer = outer.parentElement) {
    const { overflowY } =
      outer.ownerDocument.defaultView!.getComputedStyle(outer);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const frame = clientFrame(outer);
    const { top: from, bottom: to } = element.getBoundingClientRect();
    outer.scrollBy({
      top: scrollToShow(
        { from: frame.localY(from), to: frame.localY(to) },
        { from: 0, to: outer.clientHeight },
      ),
      behavior: "instant",
    });
  }
}
