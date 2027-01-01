interface Held {
  readonly element: HTMLElement;
  readonly layer: HTMLElement;
}

function stands({ layer }: Held): boolean {
  return layer.isConnected && layer.hidden === false;
}

/**
 * pdf.js removes the layers of a page that was left long ago, and hides them
 * until it has drawn the page again. The browser then drops the focus to the
 * body, where no key reaches the reader, so the focus waits on the pages.
 */
export function bindPageFocus(options: {
  readonly viewer: HTMLElement;
  readonly signal: AbortSignal;
}): void {
  const { viewer, signal } = options;
  let held: Held | null = null;
  const observer = new MutationObserver(() => {
    if (!held) return;
    const { element, layer } = held;
    const { activeElement, body } = viewer.ownerDocument;
    if (stands(held)) {
      if (activeElement === viewer) element.focus({ preventScroll: true });
      return;
    }
    if (activeElement === element || activeElement === body)
      viewer.focus({ preventScroll: true });
    if (!layer.isConnected) release();
  });
  const release = () => {
    held = null;
    observer.disconnect();
  };
  viewer.addEventListener(
    "focusin",
    ({ target }) => {
      const element = target as HTMLElement;
      if (element === viewer && held && !stands(held)) return;
      release();
      const layer = element.closest<HTMLElement>(".page > *");
      if (!layer) return;
      held = { element, layer };
      observer.observe(viewer, { childList: true });
      observer.observe(layer.parentElement!, { childList: true });
      observer.observe(layer, { attributeFilter: ["hidden"] });
    },
    { signal },
  );
  signal.addEventListener("abort", release);
}
