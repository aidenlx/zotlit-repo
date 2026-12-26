import type { BatchUpdateResult } from "#desktop/note-feature/update-batch.ts";
import { Effect, Schema } from "effect";
import type { App } from "obsidian";

import { Notifier, reportOutcome } from "@zotlit/obsidian-kit/notifier.ts";
import type {
  NoticeMessage,
  OutcomeCopy,
} from "@zotlit/obsidian-kit/notifier.ts";
import { unknownProfileDiagnostic } from "@zotlit/obsidian-kit/profile-stamp.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { unreadableLibraryText } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import { linkOutcomeNotices } from "@zotlit/plugin-services/obsidian/protocol/notices.ts";

import { NoteLinkOutcome } from "./outcome.ts";

import { BatchUpdateRefusedError } from "#desktop/note-feature/update-batch.ts";
import {
  noteOperationDiagnosticNotice,
  renderFailureNotice,
} from "#desktop/note-feature/update-single.ts";
import {
  batchImportAllToast,
  batchImportToast,
  importNotices,
} from "#desktop/note-import/batch-import-notices.ts";

export const showNoteLinkOutcome = Effect.fn("protocol.showNoteLinkOutcome")(
  function* (outcome: NoteLinkOutcome, options: NoticeHost) {
    const notifier = yield* Notifier;
    const show = (message: NoticeMessage) =>
      Effect.asVoid(notifier.show(message));
    yield* NoteLinkOutcome.$match(outcome, {
      ...linkOutcomeNotices(show, Effect.void),
      UnknownProfile: ({ text }) =>
        show(noteOperationDiagnosticNotice(unknownProfileDiagnostic(text))),
      UpdateMany: ({ exit }) => reportOutcome(exit, batchUpdateToast(options)),
      UpdateAll: ({ exit }) => reportOutcome(exit, updateAllToast(options)),
      ImportNotes: ({ exit }) =>
        reportOutcome(exit, importNotices(batchImportToast(options))),
      ImportAllNotes: ({ exit }) =>
        reportOutcome(exit, importNotices(batchImportAllToast(options))),
    });
  },
);

interface NoticeHost {
  readonly app?: App;
}

const batchUpdateToast = (
  host: NoticeHost,
): OutcomeCopy<BatchUpdateResult> => ({
  success: batchUpdateNotice,
  error: batchUpdateErrorNotice(host),
});

const batchUpdateErrorNotice =
  (host: NoticeHost) =>
  (error: unknown): NoticeMessage =>
    Schema.is(BatchUpdateRefusedError)(error)
      ? error.message
      : renderFailureNotice(m.batch_update_run_failed(), error, host);

function batchUpdateNotice(result: BatchUpdateResult): string | undefined {
  switch (result.outcome) {
    case "db-unavailable":
      return unreadableLibraryText(
        result.pack,
        m.batch_update_db_unavailable(),
      );
    case "empty-selection":
    case "not-found":
      return m.notice_protocol_item_not_found();
    default:
      return undefined;
  }
}

function updateAllNotice(result: BatchUpdateResult): string | undefined {
  switch (result.outcome) {
    case "db-unavailable":
      return unreadableLibraryText(
        result.pack,
        m.batch_update_db_unavailable(),
      );
    case "empty-selection":
      return m.batch_update_all_empty();
    case "no-library-in-scope":
      return m.batch_all_no_library_in_scope();
    case "unavailable-target":
      return m.batch_all_library_unavailable();
    case "collection-not-found":
      return m.notice_collection_not_found();
    default:
      return undefined;
  }
}

const updateAllToast = (host: NoticeHost): OutcomeCopy<BatchUpdateResult> => ({
  success: updateAllNotice,
  error: batchUpdateErrorNotice(host),
});
