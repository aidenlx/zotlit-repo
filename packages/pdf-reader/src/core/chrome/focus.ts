import type {
  RefObject,
  TargetedKeyboardEvent,
  TargetedMouseEvent,
} from "preact";
import { useEffect, useLayoutEffect } from "preact/hooks";

const rootOf = (element: HTMLElement) =>
  element.closest("[data-zpr-part='root']")!;
const partIn = (root: Element, part: string) =>
  root.querySelector<HTMLElement>(`[data-zpr-part='${part}']`);

export function keepFocusInReader(
  event: TargetedMouseEvent<HTMLElement>,
): void {
  event.preventDefault();
  const root = rootOf(event.currentTarget);
  if (!root.contains(root.ownerDocument.activeElement))
    partIn(root, "scroller")?.focus({ preventScroll: true });
}

export function hideArrowsFromExtensions(
  event: TargetedKeyboardEvent<HTMLElement>,
): void {
  if (event.key.startsWith("Arrow")) event.stopPropagation();
}

const readersAwaitingRowFocus = new WeakSet<Element>();

export function useReturnFocusToTools(
  ref: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const all = ref.current!;
    const root = rootOf(all);
    return () => {
      if (!all.contains(all.ownerDocument.activeElement)) return;
      const wasButton = partIn(all, "tools") !== null;
      queueMicrotask(() => {
        const button = partIn(root, "tools");
        if (wasButton && !button) readersAwaitingRowFocus.add(root);
        (button ?? partIn(root, "scroller"))?.focus();
      });
    };
  }, [ref]);
}

export function useFocusHeldToolAfterButton(
  ref: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const row = ref.current!;
    if (readersAwaitingRowFocus.delete(rootOf(row)))
      row.querySelector<HTMLElement>("[aria-pressed='true']")?.focus();
  }, [ref]);
}
