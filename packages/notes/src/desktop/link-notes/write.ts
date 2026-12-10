import { Effect } from "effect";
import type { TFile } from "obsidian";

import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";

import { withNoteIdentity } from "#core/note-identity.ts";

export const linkNote = Effect.fn("LinkNotes.linkNote")(function* (
  file: TFile,
  indexedKey: string,
) {
  const vault = yield* Vault;
  let linked = false;
  yield* vault.process(file, (text) => {
    const next = withNoteIdentity(text, {
      kind: "literature-note",
      key: indexedKey,
    });
    linked = next !== text;
    return next;
  });
  return linked;
});
