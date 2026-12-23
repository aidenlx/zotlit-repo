import { linePricingUrl } from "@zotlit/account/core/cloud.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { KeepStop } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import { WEBDAV_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";

import { ZOTERO_KEYS_URL } from "./open-attachment.ts";

export interface StopActions {
  readonly signIn: () => void;
  readonly open: (url: string) => void;
}

export function stopNotice(
  reason: KeepStop,
  actions: StopActions,
): NoticeContent {
  switch (reason) {
    case "signed-out":
      return {
        title: m.keep_stop_signed_out(),
        actions: [
          { label: m.settings_account_sign_in_action(), run: actions.signIn },
        ],
      };
    case "plan-required":
      return {
        title: m.keep_stop_plan_required(),
        actions: [
          {
            label: m.notice_open_mobile_plans_action(),
            run: () => actions.open(linePricingUrl()),
          },
        ],
      };
    case "offline":
      return { title: m.keep_stop_offline() };
    case "stalled":
      return { title: m.keep_stop_stalled() };
    case "zotero-storage-offline":
      return { title: m.keep_stop_zotero_storage_offline() };
    case "not-in-source":
      return { title: m.keep_stop_not_in_cloud() };
    case "not-in-zotero-storage":
      return { title: m.keep_stop_not_in_zotero_storage() };
    case "no-api-key":
      return {
        title:
          __CLOUD_LINE__ === null
            ? m.keep_stop_no_api_key()
            : m.keep_stop_no_zotero_access(),
      };
    case "no-file-access":
      return {
        title: m.keep_stop_no_file_access(),
        actions: [
          {
            label: m.notice_open_mobile_key_settings_action(),
            run: () => actions.open(ZOTERO_KEYS_URL),
          },
        ],
      };
    case "rate-limited":
      return { title: m.keep_stop_rate_limited() };
    case "over-size-limit":
      return {
        title: m.keep_stop_over_size({
          limit: Math.round(WHOLE_FILE_LIMIT / (1024 * 1024)),
        }),
      };
    case "over-file-limit":
      return {
        title: m.keep_stop_over_file_limit({
          limit: Math.round(WEBDAV_FILE_LIMIT / 1_000_000_000),
        }),
      };
    case "size-unknown":
      return { title: m.keep_stop_size_unknown() };
    case "file-changed":
      return { title: m.keep_stop_file_changed() };
    case "webdav-setup":
      return { title: m.keep_stop_webdav_setup() };
    case "webdav-refused":
      return {
        title: m.keep_stop_webdav_refused(),
        lines: [m.notice_open_mobile_webdav_refused_address()],
      };
    case "webdav-digest":
      return { title: m.keep_stop_webdav_digest() };
    case "webdav-offline":
      return { title: m.keep_stop_webdav_offline() };
    case "not-on-webdav":
      return { title: m.keep_stop_not_on_webdav() };
    case "no-range":
      return {
        title: m.keep_stop_no_range({
          limit: Math.round(WHOLE_FILE_LIMIT / (1024 * 1024)),
        }),
      };
    case "unreadable-zip":
      return { title: m.keep_stop_unreadable_zip() };
    case "several-files":
      return { title: m.keep_stop_several_files() };
    case "store-failed":
      return { title: m.keep_stop_store_failed() };
    case "device-full":
      return { title: m.keep_stop_device_full() };
    case "failed":
      return { title: m.keep_stop_failed() };
  }
}

const NO_ACTIONS: StopActions = { signIn: () => {}, open: () => {} };

export const stopTitle = (reason: KeepStop) =>
  stopNotice(reason, NO_ACTIONS).title;
