import type { ReaderMenuEvent } from "#kit/reader.ts";

/** Zotero sets `currentID` only from the sidebar and the annotation popup, not for a right-click on the page. */
export function annotationTarget({
  ids,
  currentID,
}: ReaderMenuEvent<"createAnnotationContextMenu">["params"]):
  | string
  | undefined {
  return currentID ?? (ids.length === 1 ? ids[0] : undefined);
}
