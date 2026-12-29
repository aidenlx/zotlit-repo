import { fileURLToPath } from "node:url";

export const EXCLUDE_MESSAGE_PREFIXES = [
  "dev_replica_benchmark_",
  "zotero.",
  "reader_",
  "pdf_reader_",
] as const;

export const INCLUDE_MESSAGES = [
  "zotero.pane_obsidian_section",
  "zotero.pane_live_updates",
  "zotero.pane_address",
] as const;

/** main.js holds these in each locale, because they render before or without the Language Pack of the Resource Pack. */
export const TARGET_LOCALE_MESSAGE_PREFIXES = [
  "settings_resource_pack_",
  "notice_resource_pack",
  "settings_citation_engine_",
  "notice_version_mismatch_",
  "settings_page_advanced",
  "settings_advanced_logging_heading",
  "settings_log_",
] as const;

export const MESSAGES_DIRECTORY = fileURLToPath(
  new URL("../generated", import.meta.url),
);
