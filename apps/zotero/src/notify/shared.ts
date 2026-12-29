import type { Library } from "#kit/library.ts";
import type { ReaderInstance } from "#kit/reader.ts";
import type { CompanionPrefs } from "#prefs/index.ts";

export function notifyEnabled(prefs: CompanionPrefs["Service"]): boolean {
  return prefs.read("extensions.zotlit.notify") === true;
}

export function notifyUrl(
  prefs: CompanionPrefs["Service"],
): string | undefined {
  const stored = prefs.read("extensions.zotlit.notify-url");
  const url = typeof stored === "string" ? stored.trim() : "";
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
