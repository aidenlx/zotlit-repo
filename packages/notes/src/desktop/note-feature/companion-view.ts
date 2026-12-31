import type { InteractiveCreationPorts } from "#obsidian/note-feature/creation-view.ts";
import type { CompanionNoteTarget } from "#obsidian/note-feature/types.ts";
import { Effect } from "effect";
import type { App } from "obsidian";

import type { ItemRef } from "@zotlit/db";
import type { NoticeMessage } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { noteOperationDiagnosticContent } from "#obsidian/note-feature/update-single.ts";

export type { LiteratureNoteOutcome as CompanionLinkOutcome } from "#obsidian/note-feature/navigation.ts";
import type { LiteratureNoteOutcome as CompanionLinkOutcome } from "#obsidian/note-feature/navigation.ts";
import type { CompanionLinkOptions } from "#obsidian/note-feature/navigation.ts";

import { openLiteratureNote } from "#obsidian/note-feature/navigation.ts";

export const openCompanionNote = Effect.fn("openCompanionNote")(function* (
  deps: InteractiveCreationPorts,
  ref: ItemRef,
  options: CompanionLinkOptions,
) {
  const outcome = yield* followCompanionLink(deps, ref, options);
  const notice = companionLinkNotice(deps.app, outcome);
  if (notice !== undefined && notice !== "")
    yield* (yield* Notifier).show(notice);
});

export const followCompanionLink = Effect.fn("CompanionLink.follow")(
  (
    deps: InteractiveCreationPorts,
    ref: ItemRef,
    options: CompanionLinkOptions,
  ) =>
    openLiteratureNote(deps, ref.indexedKey, {
      source: "companion",
      ...options,
    }),
);

export function companionLinkNotice(
  app: App,
  outcome: CompanionLinkOutcome,
): NoticeMessage | undefined {
  switch (outcome.outcome) {
    case "refused":
    case "opened-as-is":
      return companionNoteNotice(app, outcome.target);
    case "metadata-no-note":
      return m.notice_update_metadata_no_note();
    default:
      return undefined;
  }
}

export function companionNoteNotice(
  app: App,
  target: CompanionNoteTarget,
): NoticeMessage | undefined {
  if (target.outcome !== "create" && target.diagnostic)
    return noteOperationDiagnosticContent(
      { app, recoveryApp: app },
      target.diagnostic,
    );
  if (target.outcome === "existing" && target.keptProfile)
    return m.notice_literature_note_profile_kept({
      label: target.keptProfile.label ?? m.settings_profile_default_name(),
    });
  return undefined;
}
