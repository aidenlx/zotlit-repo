import { fileURLToPath } from "node:url";

export const EXCLUDE_MESSAGE_PREFIXES = [
  "dev_replica_benchmark_",
  "zotero.",
  "reader_",
  "pdf_reader_",
] as const;

export const INCLUDE_MESSAGES = [
  "zotero.prefs_notify_section",
  "zotero.prefs_notify_enable.label",
  "zotero.prefs_notify_url",
] as const;

/** main.js holds each message that names a pack in each locale, because it can ask for the pack that brings the language. */
export const TARGET_LOCALE_MESSAGE_TEXT = /\bpacks?\b/i;

/** main.js holds these in each locale too: they show in or beside a message that names a pack, or before the pack is read. */
export const TARGET_LOCALE_MESSAGE_PREFIXES = [
  "settings_resource_pack_",
  "notice_resource_pack",
  "cited_by_pack",
  "references_engine_",
  "search_view_index_no_engine",
  "search_view_index_open_settings",
  "settings_citation_engine_fallback",
  "notice_version_mismatch_",
] as const;

export const MESSAGES_DIRECTORY = fileURLToPath(
  new URL("../generated", import.meta.url),
);
