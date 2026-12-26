import { fileURLToPath } from "node:url";

export { TARGET_LOCALE_MESSAGE_TEXT } from "@zotlit/plugin-messages/language-pack-options";

/** main.js holds these in each locale too: they show in or beside a message that names a pack, or before the pack is read. */
export const TARGET_LOCALE_MESSAGE_PREFIXES = [
  "pdf_reader_open_community_plugins",
  "notice_resource_pack",
  "settings_resource_pack_",
  "notice_version_mismatch_",
] as const;

export const INCLUDE_MESSAGE_PREFIXES = [
  "pdf_reader_",
  "reader_",
  "notice_startup_",
  "notice_below_floor_",
  "notice_installer_update_",
  "notice_version_mismatch_",
  "notice_resource_pack",
  "settings_resource_pack_",
  "settings_log_",
] as const;

export const INCLUDE_MESSAGES = [
  "modal_cancel",
  "notice_get_help",
  "settings_failed_save",
  "settings_rows_failed",
  "settings_page_advanced",
  "settings_page_advanced_desc",
  "settings_advanced_logging_heading",
  "settings_advanced_recovery_heading",
  "notice_export_log_file_failed",
  "notice_log_file_clear_failed",
  "notice_log_file_cleared",
  "notice_settings_save_failed",
  "notice_file_saved_in_vault",
  "notice_open_log_file_failed",
] as const;

export const READER_MESSAGES_DIRECTORY = fileURLToPath(
  new URL("../generated", import.meta.url),
);
