import type { InteractiveCreationPorts } from "#obsidian/note-feature/creation-view.ts";
import type {
  CreationProfileSelection,
  ProfilePreview,
} from "#obsidian/note-feature/types.ts";
import type { ProfilePick } from "#obsidian/profile/profile-picker.ts";
import { Effect } from "effect";

import { awaitModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import type { ProfileSelector } from "@zotlit/obsidian-kit/profile-stamp.ts";

import { settleProfilePick } from "#obsidian/note-feature/creation-view.ts";
import { openLiteratureNoteProfile } from "#obsidian/profile/profile-picker.ts";

export interface BatchProfilePickerOptions {
  indexedKey?: string;
  selection: CreationProfileSelection;
  previews: readonly ProfilePreview[];
  problem?: string;
}

export const chooseBatchProfile = Effect.fnUntraced(function* (
  deps: InteractiveCreationPorts,
  options: BatchProfilePickerOptions,
) {
  const styles = yield* deps.installedStyles;
  const picker: Parameters<typeof openLiteratureNoteProfile>[1] = {
    preselected: options.selection.selector,
    matchContext: "batch",
    source: options.selection.source,
    candidates:
      options.selection.problem?.kind === "overlap"
        ? options.selection.problem.candidates.map(({ id }) => id)
        : undefined,
    reason: options.selection.reason,
    problem: options.problem,
    previews: options.previews,
    styles,
    canImport: deps.importProfile !== undefined,
  };
  const pick = yield* awaitModal<ProfilePick | undefined>((resolve) =>
    openLiteratureNoteProfile(deps.app, picker, resolve),
  );
  const { choice } = yield* settleProfilePick(deps, pick, {
    indexedKey: options.indexedKey,
    useForNote: false,
  });
  const selector: ProfileSelector | undefined = choice?.id;
  return selector;
});
