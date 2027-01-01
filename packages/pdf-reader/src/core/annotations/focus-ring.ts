/**
 * Keeps one ring beside the annotation that has the focus. pdf.js clips an
 * annotation to its quads, and the clip cuts off an outline of the annotation
 * and of everything in it.
 */
export function bindFocusRing(options: {
  readonly scroller: HTMLElement;
  readonly signal: AbortSignal;
}): void {
  const { scroller, signal } = options;
  const ring = scroller.ownerDocument.createElement("div");
  ring.dataset.zprPart = "annotation-ring";
  scroller.addEventListener(
    "focusin",
    ({ target }) => {
      const annotation = (target as Element).closest<HTMLElement>(
        ".annotationLayer > section",
      );
      if (!annotation) return;
      const { left, top, width, height, zIndex } = annotation.style;
      Object.assign(ring.style, { left, top, width, height, zIndex });
      ring.classList.toggle(
        "norotate",
        annotation.classList.contains("norotate"),
      );
      annotation.after(ring);
    },
    { signal },
  );
}
