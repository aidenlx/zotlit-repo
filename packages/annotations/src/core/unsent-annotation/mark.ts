import type { UnitFields } from "./model.ts";

export interface Mark {
  readonly position: string;
  readonly sortIndex: string;
  readonly pageLabel: string;
  readonly text: string;
}

// Zotero removes this character from each text, so no part holds it.
const BETWEEN_PARTS = "\0";

export const markUnit = ({ position, sortIndex, pageLabel, text }: Mark) =>
  [position, sortIndex, pageLabel, text].join(BETWEEN_PARTS);

export function markOf({ mark }: UnitFields): Mark {
  const [position = "", sortIndex = "", pageLabel = "", text = ""] = (
    mark ?? ""
  ).split(BETWEEN_PARTS);
  return { position, sortIndex, pageLabel, text };
}
