/** The window that `element` stands in, typed with its classes: `item instanceof windowOf(element).File`. */
export function windowOf(element: Element): Window & typeof globalThis {
  return element.ownerDocument.defaultView!;
}
