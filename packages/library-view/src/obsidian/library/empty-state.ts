import { Stream } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { OnlineLibraryStatus } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import {
  accountStepOf,
  deviceKeyRefused,
  formatSyncTime,
  statusText,
} from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import type { LibraryRecovery } from "./host-port.ts";

export interface EmptyStateAction {
  readonly kind: "locate-zotero" | "open-key" | "open-settings";
  readonly label: string;
}

export interface EmptyState {
  readonly title: string;
  readonly body: string;
  readonly action: EmptyStateAction;
  readonly more: readonly EmptyStateAction[];
}

const openSettings = (): EmptyStateAction => ({
  kind: "open-settings",
  label: m.welcome_action_open_settings(),
});

function onlineEmptyState(status: OnlineLibraryStatus): EmptyState {
  const body = statusText(status, formatSyncTime);
  if (accountStepOf(status) === "sign-in")
    return {
      title: m.library_view_online_sign_in(),
      body,
      action: openSettings(),
      more: [],
    };
  if (status.kind === "no-key")
    return {
      title: m.library_view_online_no_key(),
      body: m.library_view_online_no_key_body(),
      action: { kind: "open-key", label: m.library_view_sync_add_key() },
      more: [],
    };
  return {
    title: m.library_view_online_unavailable(),
    body,
    action: deviceKeyRefused(status)
      ? { kind: "open-key", label: m.library_view_sync_check_key() }
      : openSettings(),
    more: [],
  };
}

/** The Resource Pack gave the file library no worker: the same state as the online library without the pack. */
export function packEmptyState(refusal: PackBinaryRefusal): EmptyState {
  return {
    title: m.library_view_online_unavailable(),
    body: packStatusSentence(refusal),
    action: openSettings(),
    more: [],
  };
}

export function emptyStates(
  recovery: LibraryRecovery,
): Stream.Stream<EmptyState> {
  if (recovery.kind === "online-library")
    return Stream.map(recovery.status, (status) => onlineEmptyState(status));
  return Stream.sync(() => ({
    title: m.library_view_not_found(),
    body: m.library_view_not_found_body(),
    action: { kind: "locate-zotero", label: m.library_view_locate() },
    more: [openSettings()],
  }));
}
