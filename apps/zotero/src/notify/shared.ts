import type { Library } from "#kit/library.ts";
import type { ReaderInstance } from "#kit/reader.ts";

import { prefs } from "#prefs/index.ts";

export function notifyEnabled(): boolean {
  return prefs.get<boolean>("extensions.zotlit.notify") === true;
}

export function notifyUrl(): string | undefined {
  const url = (prefs.get<string>("extensions.zotlit.notify-url") ?? "").trim();
  return url.length > 0 ? url : undefined;
}

export function currentSelection(
  library: Library["Service"],
  reader: ReaderInstance,
  libraryID: number,
): number[] {
  const keys = reader._internalReader?._state?.selectedAnnotationIDs ?? [];
  return [...keys]
    .map((key) => library.itemID(libraryID, key))
    .filter((id): id is number => id !== undefined)
    .sort((a, b) => a - b);
}
