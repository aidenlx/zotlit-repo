const ANNOTATION_STOPS = ".annotationLayer :is(a[href], [tabindex])";

const RING_AND_BAR_BORDER = 3;

function inView(stop: Element, scroller: Element): boolean {
  const box = stop.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const covered = Number.parseFloat(getComputedStyle(scroller).paddingBottom);
  const top = view.top + RING_AND_BAR_BORDER;
  const bottom = view.bottom - covered - RING_AND_BAR_BORDER;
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
  readonly signal: AbortSignal;
}): void {
  const { root, scroller, signal } = options;
  root.addEventListener(
    "keydown",
    ({ key }) => {
      if (key !== "Tab") return;
      const stops = [
        ...scroller.querySelectorAll<HTMLElement>(ANNOTATION_STOPS),
      ].map((stop) => ({ stop, isStop: inView(stop, scroller) }));
      for (const { stop, isStop } of stops) stop.tabIndex = isStop ? 0 : -1;
    },
    { signal, capture: true },
  );
}

export function letClickFocusPages(textLayer: HTMLElement | undefined): void {
  textLayer?.removeAttribute("tabindex");
}
