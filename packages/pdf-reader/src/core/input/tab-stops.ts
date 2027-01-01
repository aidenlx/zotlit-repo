import type { Sides } from "#/core/shell/free-area.ts";

const ANNOTATION_STOPS = ".annotationLayer :is(a[href], [tabindex])";

const RING_PX = 2;

function inView(stop: Element, view: Sides): boolean {
  const box = stop.getBoundingClientRect();
  const top = view.top + RING_PX;
  const bottom = view.bottom - RING_PX;
  const isWhole = box.top >= top && box.bottom <= bottom;
  const isTallerThanView = box.height > bottom - top;
  return (
    (isWhole || (isTallerThanView && box.top < bottom && box.bottom > top)) &&
    box.right > view.left &&
    box.left < view.right
  );
}

export function limitTabToAnnotationsInView(options: {
  readonly root: HTMLElement;
  readonly scroller: HTMLElement;
  readonly paperInView: () => Sides;
  readonly signal: AbortSignal;
}): void {
  const { root, scroller, paperInView, signal } = options;
  root.addEventListener(
    "keydown",
    ({ key }) => {
      if (key !== "Tab") return;
      const view = paperInView();
      const stops = [
        ...scroller.querySelectorAll<HTMLElement>(ANNOTATION_STOPS),
      ].map((stop) => ({ stop, isStop: inView(stop, view) }));
      for (const { stop, isStop } of stops) stop.tabIndex = isStop ? 0 : -1;
    },
    { signal, capture: true },
  );
}

export function letClickFocusPages(textLayer: HTMLElement | undefined): void {
  textLayer?.removeAttribute("tabindex");
}
