import type { PreparedProfileSwitch } from "./types.ts";

export type ImportedNotesChoice =
  | { kind: "none" }
  | { kind: "unavailable" }
  | { kind: "offer"; count: number };

export function importedNotesChoice(
  importedNotes: PreparedProfileSwitch["importedNotes"],
): ImportedNotesChoice {
  if (importedNotes === null) return { kind: "unavailable" };
  if (importedNotes.length === 0) return { kind: "none" };
  return { kind: "offer", count: importedNotes.length };
}
