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

/** main.js holds these in each locale, because they render before or without the Language Pack of the Resource Pack. */
export const TARGET_LOCALE_MESSAGE_PREFIXES = [
  "settings_resource_pack_",
  "notice_resource_pack",
  "cited_by_pack",
  "notice_pandoc_export_pack_missing",
  "settings_online_status_pack_failed",
  "notice_version_mismatch_",
] as const;

export const MESSAGES_DIRECTORY = fileURLToPath(
  new URL("../generated", import.meta.url),
);
