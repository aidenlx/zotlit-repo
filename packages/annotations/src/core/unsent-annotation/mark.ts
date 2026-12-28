import type { UnitFields } from "./model.ts";

export interface Mark {
  readonly position: string;
  readonly sortIndex: string;
  readonly pageLabel: string;
  readonly text: string;
}

// zotero.org removes this character from each text. A Zotero on a computer keeps
// it, so the quote can hold it, and stays the last part.
const BETWEEN_PARTS = "\0";

export const markUnit = ({ position, sortIndex, pageLabel, text }: Mark) =>
  [position, sortIndex, pageLabel, text].join(BETWEEN_PARTS);

export function markOf({ mark }: UnitFields): Mark {
  const [position = "", sortIndex = "", pageLabel = "", ...text] = (
    mark ?? ""
  ).split(BETWEEN_PARTS);
  return { position, sortIndex, pageLabel, text: text.join(BETWEEN_PARTS) };
}
