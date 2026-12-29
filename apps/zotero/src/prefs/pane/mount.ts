import type { PrefsPane } from "#kit/prefs-pane-events.ts";

export function mountOf({ root }: PrefsPane, id: string): Element {
  const element = root.ownerDocument.getElementById(id);
  if (!element) throw new Error(`the ZotLit pane has no #${id}`);
  return element;
}
