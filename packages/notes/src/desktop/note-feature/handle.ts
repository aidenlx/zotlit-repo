import type { NoteCreation } from "#obsidian/note-feature/creation-handle.ts";
import type { NoteFeature } from "#obsidian/note-feature/service.ts";
import type {
  CreateNoteOptions,
  CreateNoteResult,
  UpdateResult,
} from "#obsidian/note-feature/types.ts";
import type { Effect } from "effect";
import type { TFile } from "obsidian";

import type { ExcerptOutcomeScope } from "@zotlit/annotations/obsidian/excerpt-image/outcome-scope.ts";
import type { Item } from "@zotlit/db";
import type { ProfileSelector } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { UpdateScope } from "@zotlit/protocol";

import type { NoteCitations } from "./citations-handle.ts";

import { plainNoteError } from "#obsidian/note-feature/errors.ts";

export interface NoteFeatureHandle extends NoteCitations, NoteCreation {
  updateNote(
    file: TFile,
    options: {
      indexedKey: string;
      scope?: UpdateScope;
      profile?: ProfileSelector;
      beforeWrite?: () => void;
    },
  ): Promise<UpdateResult>;
  getImportedNotesForItem(indexedKey: string): Promise<TFile[]>;
  replacedKeys(file: TFile): Promise<ReadonlySet<string>>;
  createNote(
    item: Item,
    options?: CreateNoteOptions,
  ): Promise<CreateNoteResult>;
  overwriteNote(
    file: TFile,
    indexedKey: string,
    options?: { outcomes?: ExcerptOutcomeScope },
  ): Promise<UpdateResult>;
}

export function bindNoteFeature(
  bridge: Pick<EffectBridge, "runPromise">,
  service: NoteFeature["Service"],
  edges: NoteCitations & NoteCreation,
): NoteFeatureHandle {
  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    bridge.runPromise(effect).catch((error: unknown) => {
      throw plainNoteError(error);
    });
  return {
    ...edges,
    createNote: (item, options) => run(service.createNote(item, options)),
    updateNote: (file, options) => run(service.updateNote(file, options)),
    overwriteNote: (file, indexedKey, options) =>
      run(service.overwriteNote(file, indexedKey, options)),
    replacedKeys: (file) => run(service.replacedKeys(file)),
    getImportedNotesForItem: (indexedKey) =>
      run(service.getImportedNotesForItem(indexedKey)),
  };
}
