export interface MoveWatch extends Disposable {
  /** Takes the place where the element stands now as the one to watch. */
  again(): void;
}

/** Calls `onMove` once when the element leaves its place in the window. A canvas moves its cards by a transform, which gives no event of its own. */
export function watchMove(element: HTMLElement, onMove: () => void): MoveWatch {
  let observer: IntersectionObserver | null = null;
  const watch = (threshold: number) => {
    observer?.disconnect();
    const { documentElement, defaultView } = element.ownerDocument;
    const { left, top, right, bottom } = element.getBoundingClientRect();
    const { clientWidth, clientHeight } = documentElement;
    const sides = [top, clientWidth - right, clientHeight - bottom, left];
    let first = true;
    observer = new defaultView!.IntersectionObserver(
      (entries) => {
        const ratio = entries.at(-1)!.intersectionRatio;
        if (!first) {
          observer?.disconnect();
          onMove();
        } else if (ratio > 0 && ratio !== threshold) watch(ratio);
        first = false;
      },
      {
        root: element.ownerDocument,
        rootMargin: sides.map((side) => `${-Math.floor(side)}px`).join(" "),
        threshold,
      },
    );
    observer.observe(element);
  };
  watch(1);
  return {
    again: () => watch(1),
    [Symbol.dispose]: () => observer?.disconnect(),
  };
}
