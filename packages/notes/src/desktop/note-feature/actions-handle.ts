import type { NoteImportView } from "#desktop/note-import/view.ts";
import type { InteractiveCreationPorts } from "#obsidian/note-feature/creation-view.ts";
import type { SwitchProfileAction } from "#obsidian/note-feature/switch-view.ts";
import type { ActiveNote } from "#obsidian/note-feature/update-notes-view.ts";
import type {
  BatchUpdateNotices,
  UpdateNoteAction,
} from "#obsidian/note-feature/update-single.ts";
import type { Context, Effect } from "effect";
import type { TFile } from "obsidian";

import { exitOver, valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";

import type { NoteActionPorts, NoteActionServices } from "./actions-view.ts";
import {
  overwriteNote,
  reimportNote,
  updateAll,
  updateNotes,
} from "./actions-view.ts";
import type { BatchUpdateOptions } from "./update-batch.ts";

import { bindSwitchProfile } from "#obsidian/note-feature/switch-view.ts";
import { awaitUpdateNotesChoice } from "#obsidian/note-feature/update-notes-view.ts";
import { bindUpdateNote } from "#obsidian/note-feature/update-single.ts";

export interface NoteActions {
  readonly switchProfile: SwitchProfileAction;
  readonly updateNote: UpdateNoteAction;
  overwriteNote(file: TFile, itemKey: string): Promise<void>;
  reimportNote(file: TFile, noteKey: string): Promise<void>;
  updateAll(options?: Pick<BatchUpdateOptions, "create">): Promise<void>;
  updateNotes(note?: ActiveNote): Promise<void>;
}

export function bindNoteActions(
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit">,
  context: Context.Context<NoteActionServices>,
  ports: {
    creation: InteractiveCreationPorts;
    view: NoteImportView;
    notices: BatchUpdateNotices;
  },
): NoteActions {
  const actionPorts: NoteActionPorts = {
    ...ports.creation,
    batchImport: { view: ports.view, bridge },
    batchUpdate: { notices: ports.notices, view: ports.view, bridge },
    chooseNotes: (note) => awaitUpdateNotesChoice(ports.creation.app, note),
  };
  const runExit = exitOver(bridge, context);
  const run = async <E>(effect: Effect.Effect<void, E, NoteActionServices>) =>
    valueOr(await runExit(effect), undefined);
  return {
    switchProfile: bindSwitchProfile(bridge, context, ports.creation),
    updateNote: bindUpdateNote(bridge, context, ports.creation),
    overwriteNote: (file, itemKey) =>
      run(overwriteNote(actionPorts, file, itemKey)),
    reimportNote: (file, noteKey) =>
      run(reimportNote(actionPorts, file, noteKey)),
    updateAll: (options) => run(updateAll(actionPorts, options)),
    updateNotes: (note) => run(updateNotes(actionPorts, note)),
  };
}
