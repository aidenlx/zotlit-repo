import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";

/**
 * When the focused element in the box is removed, moves the focus to the first
 * enabled button in the box, as soon as there is one.
 */
export function useKeptFocus(boxRef: RefObject<HTMLElement | null>): void {
  const focusedRef = useRef<Element | null>(null);
  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const enter = (event: FocusEvent) => {
      focusedRef.current = event.target as Element;
    };
    const leave = () => {
      focusedRef.current = null;
    };
    element.addEventListener("focusin", enter);
    element.addEventListener("focusout", leave);
    return () => {
      element.removeEventListener("focusin", enter);
      element.removeEventListener("focusout", leave);
    };
  }, [boxRef]);
  useLayoutEffect(() => {
    if (
      !boxRef.current ||
      !focusedRef.current ||
      focusedRef.current.isConnected
    )
      return;
    const { activeElement, documentElement } = boxRef.current.ownerDocument;
    if (activeElement !== null && activeElement !== documentElement) {
      focusedRef.current = null;
      return;
    }
    boxRef.current.querySelector<HTMLElement>("button:enabled")?.focus();
  });
}
