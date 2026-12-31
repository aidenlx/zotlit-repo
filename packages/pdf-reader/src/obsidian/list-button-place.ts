import type { ItemView } from "obsidian";

/**
 * Beside the arrows of Obsidian, which builds the header of a view once and
 * hides the arrows on an iPad with its native header. With no arrows there is
 * no place, and the reader draws its button over the paper.
 */
export function addListButtonPlace(view: ItemView): HTMLElement | undefined {
  const arrows = view.containerEl.querySelector(".view-header-nav-buttons");
  if (!arrows) return undefined;
  const place = view.containerEl.doc.createElement("div");
  arrows.after(place);
  return place;
}
