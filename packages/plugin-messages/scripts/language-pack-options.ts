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
  "item_search_component_missing",
  "notice_pandoc_export_pack_missing",
  "profile_preview_citation_engine_absent",
  "query_view_search_unavailable_component",
  "references_engine_",
  "search_view_index_no_",
  "search_view_index_open_settings",
  "settings_citation_engine_desc",
  "settings_citation_engine_fallback",
  "settings_citation_engine_licence",
  "settings_online_status_pack_failed",
  "notice_version_mismatch_",
] as const;

export const MESSAGES_DIRECTORY = fileURLToPath(
  new URL("../generated", import.meta.url),
);
