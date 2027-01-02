import type {
  FailureReason,
  GivenPaper,
  UndoRefusal,
  WayBlock,
  WayName,
} from "#core/paper-details/model.ts";

import * as m from "@zotlit/plugin-messages/messages.ts";

export function optionText(way: WayName): string {
  switch (way) {
    case "recognize":
      return m.paper_details_recognize_option();
    case "identifier":
      return m.paper_details_identifier_option();
    case "existing":
      return m.paper_details_existing_option();
    case "title":
      return m.paper_details_title_option();
  }
}

export function hintText(way: WayName, { online }: { online: boolean }) {
  switch (way) {
    case "recognize":
      return m.paper_details_recognize_hint();
    case "identifier":
      return m.paper_details_identifier_hint();
    case "existing":
      return online
        ? m.paper_details_existing_hint_online()
        : m.paper_details_existing_hint_local();
    case "title":
      return m.paper_details_title_hint();
  }
}

export function submitText(way: WayName | null): string {
  switch (way) {
    case "recognize":
      return m.paper_details_recognize_submit();
    case "identifier":
      return m.paper_details_identifier_submit();
    case "existing":
      return m.paper_details_existing_submit();
    case "title":
    case null:
      return m.paper_details_title_submit();
  }
}

export function blockText(block: WayBlock): string {
  switch (block) {
    case "needs-computer":
      return m.paper_details_block_needs_computer();
    case "zotero-closed":
      return m.paper_details_block_zotero_closed();
    case "no-companion":
      return m.paper_details_block_no_companion();
    case "local-api-disabled":
      return m.capability_local_api_disabled_detail();
    case "zotero-too-old":
      return m.paper_details_block_zotero_too_old();
    case "read-only":
      return m.paper_details_block_read_only();
    case "no-permission":
      return m.paper_details_block_no_permission();
  }
}

export function failureText(
  reason: FailureReason,
  { way, online }: { way: WayName; online: boolean },
): string {
  switch (reason) {
    case "no-match":
      return way === "identifier"
        ? m.paper_details_failed_no_match_identifier()
        : m.paper_details_failed_no_match_file();
    case "no-identifier":
      return m.paper_details_failed_no_identifier();
    case "no-text":
      return m.paper_details_failed_no_text();
    case "unreadable":
      return m.paper_details_failed_unreadable();
    case "file-missing":
      return m.paper_details_failed_file_missing();
    case "offline":
      return m.paper_details_failed_offline();
    case "not-in-library":
      return m.paper_details_failed_not_in_library();
    case "not-pdf-or-epub":
      return m.paper_details_failed_file_type();
    case "read-only":
      return m.paper_details_failed_read_only();
    case "unauthorized":
      return online
        ? m.paper_details_failed_unauthorized_online()
        : m.paper_details_failed_unauthorized_local();
    case "changed":
      return m.paper_details_failed_changed();
    case "paper-missing":
      return m.paper_details_failed_paper_missing();
    case "has-parent":
      return m.paper_details_failed_has_paper();
    case "unreachable":
      return m.paper_details_failed_no_zotero_local();
    case "unavailable":
      return online
        ? m.paper_details_failed_no_zotero_online()
        : m.paper_details_failed_no_zotero_local();
    case "refused":
      return m.paper_details_failed_companion();
    case "update-required":
      return m.paper_details_failed_obsidian_update();
    case "timed-out":
      return m.paper_details_failed_timed_out();
    case "error":
    case "unknown":
      return m.paper_details_failed_unclear();
  }
}

export function undoRefusalText(reason: UndoRefusal): string {
  switch (reason) {
    case "changed":
    case "has-parent":
    case "paper-missing":
      return m.paper_details_undo_refused_changed();
    case "changed-or-expired":
      return m.paper_details_undo_refused_expired();
    case "unauthorized":
    case "read-only":
      return m.paper_details_undo_refused_access();
    case "unavailable":
    case "unreachable":
      return m.paper_details_undo_refused_no_zotero();
    case "refused":
      return m.paper_details_failed_companion();
    case "update-required":
      return m.paper_details_failed_obsidian_update();
    case "timed-out":
    case "error":
    case "unknown":
      return m.paper_details_undo_refused_unclear();
  }
}

export function resultText({ way }: Pick<GivenPaper, "way">): string {
  switch (way) {
    case "recognize":
    case "identifier":
      return m.paper_details_done_added();
    case "existing":
      return m.paper_details_done_moved();
    case "title":
      return m.paper_details_done_title_only();
  }
}

export function undoText({
  way,
  undo,
}: Pick<GivenPaper, "way" | "undo">): string {
  if (undo === null) return m.paper_details_undo_none();
  switch (way) {
    case "recognize":
    case "identifier":
      return m.paper_details_undo_companion();
    case "existing":
      return m.paper_details_undo_existing();
    case "title":
      return m.paper_details_undo_title();
  }
}

export const undoneText = ({ way, paper: { title } }: GivenPaper): string =>
  way === "title"
    ? m.paper_details_undone_trashed({ title })
    : m.paper_details_undone();
