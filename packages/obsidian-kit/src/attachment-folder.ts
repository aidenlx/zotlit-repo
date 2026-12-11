import { Effect } from "effect";
import { TFolder, normalizePath } from "obsidian";

import { normalizeFolderPath } from "#ensure-folder.ts";
import { Vault } from "#obsidian-vault.ts";

/**
 * The folder of a new attachment of the note at `notePath`: the configured
 * folder, or else the folder that Obsidian's "Default location for new
 * attachments" gives. This reads the vault only. The caller that saves a file
 * creates the folder.
 */
export const attachmentFolderPath = (
  folderPath: string | null,
  notePath: string,
): Effect.Effect<string, never, Vault> =>
  folderPath
    ? Effect.succeed(normalizeFolderPath(folderPath))
    : Effect.gen(function* () {
        const vault = yield* Vault;
        const note = yield* vault.getFileByPath(notePath);
        const location = yield* vault.attachmentLocation;
        const path = locationFolder(location, note?.parent ?? null);
        const held = yield* vault.getAbstractFileByPathInsensitive(path);
        if (held instanceof TFolder) return normalizeFolderPath(held.path);
        return held ? "/" : normalizeFolderPath(path);
      });

// As Obsidian's Vault.getAvailablePathForAttachments chooses the folder.
function locationFolder(location: string, parent: TFolder | null): string {
  if (location === "." || location === "./")
    return normalizePath(parent?.path ?? "");
  if (location.startsWith("./"))
    return normalizePath(
      (parent && !parent.isRoot() ? `${parent.path}/` : "") + location.slice(2),
    );
  return normalizePath(location);
}
