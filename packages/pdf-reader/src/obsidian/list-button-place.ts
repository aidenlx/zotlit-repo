import type { ItemView } from "obsidian";

/** Obsidian builds the header of a view once, so an element added there stays. */
export function addListButtonPlace(view: ItemView): HTMLElement | undefined {
  const arrows = view.containerEl.querySelector(".view-header-nav-buttons");
  if (!arrows) return undefined;
  const place = view.containerEl.doc.createElement("div");
  arrows.after(place);
  return place;
}
