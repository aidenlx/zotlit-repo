// Writes zotero-key to one note.
import { Effect } from "effect";
import type { TFile } from "obsidian";

import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";

import { withZoteroKey } from "#core/link-notes/zotero-key.ts";

export const linkNote = Effect.fn("LinkNotes.linkNote")(function* (
  file: TFile,
  indexedKey: string,
) {
  const vault = yield* Vault;
  let linked = false;
  yield* vault.process(file, (text) => {
    const next = withZoteroKey(text, indexedKey);
    linked = next !== text;
    return next;
  });
  return linked;
});
