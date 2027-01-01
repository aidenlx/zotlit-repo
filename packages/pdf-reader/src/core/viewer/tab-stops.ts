import type {
  PageEvent,
  PageView,
  ReaderViewer,
} from "#/core/viewer/viewer.ts";

/**
 * pdf.js makes a tab stop of each text layer and each annotation that it has
 * drawn, and it keeps pages drawn that were left long ago. The browser scrolls
 * to the stop that Tab reaches, so only the annotations in view stay a stop.
 */
export function keepTabStopsInView(
  viewer: ReaderViewer,
  scroller: HTMLElement,
): void {
  const View = scroller.ownerDocument.defaultView!.IntersectionObserver;
  const observer = new View(
    (entries) => {
      for (const { target, isIntersecting } of entries)
        (target as HTMLElement).tabIndex = isIntersecting ? 0 : -1;
    },
    { root: scroller },
  );
  viewer.signal.addEventListener("abort", () => observer.disconnect(), {
    once: true,
  });
  viewer.on<PageEvent>("textlayerrendered", ({ source }) => {
    const text = (source as PageView).textLayer?.div;
    if (text) text.tabIndex = -1;
  });
  const watch = ({ source }: PageEvent) => {
    for (const stop of (source as PageView).div.querySelectorAll(
      ".annotationLayer :is(a[href], [tabindex])",
    ))
      observer.observe(stop);
  };
  viewer.on("annotationlayerrendered", watch);
  viewer.on("linkannotationsadded", watch);
}
