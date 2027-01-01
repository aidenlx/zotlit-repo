/** pdf.js clips an annotation to its quads, and the clip cuts off an outline of the annotation and of everything in it. */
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
      const focused = target as Element;
      if (!focused.matches(":is(a, section):focus-visible")) return;
      const annotation = focused.closest<HTMLElement>(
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
  scroller.addEventListener("focusout", () => ring.remove(), { signal });
}
