import type {
  RefObject,
  TargetedKeyboardEvent,
  TargetedMouseEvent,
} from "preact";
import { useEffect, useLayoutEffect } from "preact/hooks";

import { useChrome } from "./model.ts";

const rootOf = (element: HTMLElement) =>
  element.closest("[data-zpr-part='root']")!;
const partIn = (root: Element, part: string) =>
  root.querySelector<HTMLElement>(`[data-zpr-part='${part}']`);

export function useKeepFocusInReader() {
  const { actions } = useChrome();
  return (event: TargetedMouseEvent<HTMLElement>) => {
    event.preventDefault();
    const root = rootOf(event.currentTarget);
    if (!root.contains(root.ownerDocument.activeElement)) actions.focusPaper();
  };
}

export function moveFocusToColors(from: HTMLElement): void {
  if (from !== from.ownerDocument.activeElement) return;
  partIn(rootOf(from), "selection-recent")
    ?.querySelector<HTMLElement>("[role='radio']")
    ?.focus({ preventScroll: true });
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
  const { actions } = useChrome();
  useLayoutEffect(() => {
    const all = ref.current!;
    const root = rootOf(all);
    return () => {
      if (!all.contains(all.ownerDocument.activeElement)) return;
      const wasButton = partIn(all, "tools") !== null;
      queueMicrotask(() => {
        const button = partIn(root, "tools");
        if (wasButton && !button) readersAwaitingRowFocus.add(root);
        if (root.ownerDocument.activeElement !== root.ownerDocument.body)
          return;
        if (button) button.focus({ preventScroll: true });
        else actions.focusPaper();
      });
    };
  }, [ref, actions]);
}

export function useFocusHeldToolAfterButton(
  ref: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const row = ref.current!;
    if (readersAwaitingRowFocus.delete(rootOf(row)))
      row
        .querySelector<HTMLElement>("[aria-pressed='true']")
        ?.focus({ preventScroll: true });
  }, [ref]);
}

export function useReturnFocusToPaper(
  ref: RefObject<HTMLElement | null>,
): void {
  const { actions } = useChrome();
  useLayoutEffect(() => {
    const part = ref.current!;
    const { ownerDocument } = part;
    return () => {
      if (!part.contains(ownerDocument.activeElement)) return;
      queueMicrotask(() => {
        if (ownerDocument.activeElement === ownerDocument.body)
          actions.focusPaper();
      });
    };
  }, [ref, actions]);
}
