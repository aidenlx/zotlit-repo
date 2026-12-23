import { Stream } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { OnlineLibraryStatus } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import {
  formatSyncTime,
  statusText,
} from "@zotlit/plugin-services/obsidian/library-source/status.ts";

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
  if (status.kind === "no-key" && status.hidden)
    return {
      title: m.library_view_online_hidden(),
      body: m.library_view_online_hidden_body(),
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
  const problem =
    status.kind === "running" && !status.withoutKey && !status.sync.syncing
      ? status.sync.problem?._tag
      : undefined;
  return {
    title: m.library_view_online_unavailable(),
    body: statusText(status, formatSyncTime),
    action:
      problem === "key-invalid" || problem === "no-access"
        ? { kind: "open-key", label: m.library_view_sync_check_key() }
        : openSettings(),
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
