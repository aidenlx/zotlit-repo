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

/**
 * pdf.js makes a tab stop of each annotation that it has drawn, and it keeps
 * pages drawn that were left long ago. The browser scrolls to a stop that is not
 * wholly in view, so a Tab finds only the annotations that are.
 */
export function bindTabStops(options: {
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
      ].map((stop) => ({ stop, stands: inView(stop, scroller) }));
      for (const { stop, stands } of stops) stop.tabIndex = stands ? 0 : -1;
    },
    { signal, capture: true },
  );
}

/** pdf.js makes a tab stop of each text layer. Without it, a click on the text gives the focus to the pages, which pdf.js does not remove. */
export function dropTabStop(textLayer: HTMLElement | undefined): void {
  textLayer?.removeAttribute("tabindex");
}
