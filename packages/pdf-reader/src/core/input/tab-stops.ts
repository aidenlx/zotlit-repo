const PAGE_STOPS = ".textLayer, .annotationLayer :is(a[href], [tabindex])";

function inView(stop: Element, scroller: Element): boolean {
  const box = stop.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return (
    box.bottom > view.top &&
    box.top < view.bottom &&
    box.right > view.left &&
    box.left < view.right
  );
}

/**
 * pdf.js makes a tab stop of each text layer and each annotation that it has
 * drawn, and it keeps pages drawn that were left long ago. The browser scrolls
 * to the stop that Tab reaches, so a Tab finds only the annotations in view.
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
      const stops = [...scroller.querySelectorAll<HTMLElement>(PAGE_STOPS)].map(
        (stop) => ({
          stop,
          stands: !stop.matches(".textLayer") && inView(stop, scroller),
        }),
      );
      for (const { stop, stands } of stops) stop.tabIndex = stands ? 0 : -1;
    },
    { signal, capture: true },
  );
}
