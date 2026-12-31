import { Effect } from "effect";

import { dirname } from "@zotlit/plugin-kernel/vault-path.ts";

import { normalizeFolderPath } from "#ensure-folder.ts";
import { Vault } from "#obsidian-vault.ts";

export const ensureVaultFolder = Effect.fnUntraced(function* (path: string) {
  if (path !== "/") yield* (yield* Vault).ensureFolder(path);
});

/** Call this before `Vault.create`, which needs the parent to exist. */
export const ensureVaultParentFolder = (filePath: string) =>
  ensureVaultFolder(normalizeFolderPath(dirname(filePath)));
