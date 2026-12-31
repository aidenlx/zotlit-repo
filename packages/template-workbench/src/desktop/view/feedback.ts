import { Schema } from "effect";
import type { App } from "obsidian";

import type { UpdateResult } from "@zotlit/notes/obsidian/note-feature/types.ts";
import { updateNoteToast } from "@zotlit/notes/obsidian/note-feature/update-single.ts";
import type { PartialUnpackOutcome } from "@zotlit/notes/obsidian/template/service.ts";
import type { NoticeMessage } from "@zotlit/obsidian-kit/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export type OriginatingNoteUpdateOutcome =
  | { outcome: "no-target" }
  | { outcome: "unavailable" | "save-failed" | "not-ready"; name: string }
  | { outcome: "updated" | "refused"; name: string; result: UpdateResult };

export class OriginatingNoteUpdateError extends Schema.TaggedError<
  OriginatingNoteUpdateError,
  { readonly brand: unique symbol }
>()("OriginatingNoteUpdateError", {
  note: Schema.String,
  cause: Schema.Defect(),
}) {}

export function unpackedPartialNotices(
  result: Pick<
    PartialUnpackOutcome,
    "written" | "kept" | "otherCase" | "refused"
  >,
): string[] {
  const { written, kept, otherCase, refused } = result;
  return [
    ...(written.length > 0
      ? [m.notice_partials_unpacked({ names: written.join(", ") })]
      : []),
    ...(kept.length > 0
      ? [m.notice_partials_kept({ names: kept.join(", ") })]
      : []),
    ...(otherCase.length > 0
      ? [m.notice_partials_other_case({ names: otherCase.join(", ") })]
      : []),
    ...(refused.length > 0
      ? [m.notice_partials_refused({ names: refused.join(", ") })]
      : []),
  ];
}

export function originatingNoteUpdateNotice(
  app: App,
  result: OriginatingNoteUpdateOutcome,
): NoticeMessage | null {
  const feedback = updateNoteToast("full", { app, recoveryApp: app });
  switch (result.outcome) {
    case "no-target":
      return null;
    case "unavailable":
      return m.template_workbench_update_unavailable({ name: result.name });
    case "save-failed":
      return m.template_workbench_update_save_failed();
    case "not-ready":
      return m.template_workbench_update_not_ready();
    case "refused":
    case "updated": {
      if (result.result.bodyUpdated && !result.result.diagnostic)
        return m.template_workbench_updated_note({ name: result.name });
      const message = feedback.success(result.result);
      return !result.result.diagnostic && typeof message === "string"
        ? m.template_workbench_note_update_result({
            name: result.name,
            result: message,
          })
        : message;
    }
  }
}
