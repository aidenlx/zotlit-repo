import { Effect } from "effect";
import { basename } from "node:path";

import { processLiveText } from "@zotlit/obsidian-kit/effect-live-text.ts";
import { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";

/**
 * Moves each link from an old excerpt image to the new one in the same folder,
 * then puts the old image in the trash. The rename of Obsidian's file manager
 * asks the user about the links of each file when "Automatically update
 * internal links" is off, which is the default.
 */
export const replaceExcerpts = Effect.fnUntraced(function* (
  newPathByOldPath: ReadonlyMap<string, string>,
) {
  const vault = yield* Vault;
  const metadata = yield* MetadataCache;
  const fileManager = yield* FileManager;
  yield* metadata.whenResolved;
  const links = yield* metadata.resolvedLinks;
  for (const [source, targets] of Object.entries(links)) {
    const replaced = [...newPathByOldPath].filter(([oldPath]) =>
      Object.hasOwn(targets, oldPath),
    );
    const file = yield* vault.getFileByPath(source);
    if (replaced.length === 0 || !file) continue;
    yield* processLiveText(file, (text) =>
      replaced.reduce(
        (next, [oldPath, newPath]) =>
          next.replaceAll(basename(oldPath), basename(newPath)),
        text,
      ),
    );
  }
  for (const oldPath of newPathByOldPath.keys()) {
    const file = yield* vault.getFileByPath(oldPath);
    if (file) yield* fileManager.trashFile(file);
  }
});
