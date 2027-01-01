interface FocusInLayer {
  readonly element: HTMLElement;
  readonly layer: HTMLElement;
}

function isShown(layer: HTMLElement): boolean {
  return layer.isConnected && layer.hidden === false;
}

export function keepFocusWhenLayerGoes(options: {
  readonly viewer: HTMLElement;
  readonly signal: AbortSignal;
}): void {
  const { viewer, signal } = options;
  let held: FocusInLayer | null = null;
  const observer = new MutationObserver(() => {
    if (!held) return;
    const { element, layer } = held;
    const { activeElement, body } = viewer.ownerDocument;
    if (isShown(layer)) {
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
      if (element === viewer && held && !isShown(held.layer)) return;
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
