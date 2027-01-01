import { paperInView } from "#/core/shell/paper-in-view.ts";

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
  panel: Element | null,
): void {
  const box = paperInView(scroller);
  const hit = element.getBoundingClientRect();
  const cover = panel?.getBoundingClientRect();
  const foldedHeight = panel?.firstElementChild?.clientHeight ?? 0;
  const left = scrollToShow(
    { from: hit.left, to: hit.right },
    { from: box.left - MARGIN_PX.before, to: box.right + MARGIN_PX.after },
  );
  const isUnderPanel =
    cover !== undefined &&
    hit.left - left < cover.right &&
    hit.right - left > cover.left;
  const top = scrollToShow(
    { from: hit.top, to: hit.bottom },
    {
      from: box.top,
      to: isUnderPanel ? cover.bottom - foldedHeight : box.bottom,
    },
  );
  if (left !== 0 || top !== 0)
    scroller.scrollBy({ left, top, behavior: "instant" });
  for (let outer = scroller.parentElement; outer; outer = outer.parentElement) {
    const { overflowY } =
      outer.ownerDocument.defaultView!.getComputedStyle(outer);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const view = outer.getBoundingClientRect();
    const { top: from, bottom: to } = element.getBoundingClientRect();
    outer.scrollBy({
      top: scrollToShow({ from, to }, { from: view.top, to: view.bottom }),
      behavior: "instant",
    });
  }
}
