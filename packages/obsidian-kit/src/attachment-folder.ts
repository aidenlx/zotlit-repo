import { Effect } from "effect";
import { TFolder, normalizePath } from "obsidian";

import { dirname } from "@zotlit/plugin-kernel/vault-path.ts";

import { joinFolderPath, normalizeFolderPath } from "#ensure-folder.ts";
import { Vault } from "#obsidian-vault.ts";

/**
 * The folder of a new attachment of the note at `notePath`, saved or not yet
 * saved: the configured folder, or else the folder that Obsidian's "Default
 * location for new attachments" gives. This reads the vault only. The caller
 * that saves a file creates the folder.
 */
export const attachmentFolderPath = (
  folderPath: string | null,
  notePath: string,
): Effect.Effect<string, never, Vault> =>
  folderPath
    ? Effect.succeed(normalizeFolderPath(folderPath))
    : Effect.gen(function* () {
        const vault = yield* Vault;
        const heldNotePath = yield* vault.underHeldParent(notePath);
        const noteFolder = normalizeFolderPath(dirname(heldNotePath));
        const location = yield* vault.attachmentLocation;
        const path = locationFolder(location, noteFolder);
        const held = yield* vault.getAbstractFileByPathInsensitive(path);
        if (held instanceof TFolder) return normalizeFolderPath(held.path);
        return held ? "/" : normalizeFolderPath(path);
      });

// As Obsidian's Vault.getAvailablePathForAttachments chooses the folder.
function locationFolder(location: string, noteFolder: string): string {
  if (location === "." || location === "./") return noteFolder;
  if (location.startsWith("./"))
    return normalizePath(joinFolderPath(noteFolder, location.slice(2)));
  return normalizePath(location);
}
