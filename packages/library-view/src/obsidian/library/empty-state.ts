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

/** What the Library View shows in place of the papers while its library source does not read. */
export interface EmptyState {
  readonly title: string;
  readonly body: string;
  /** The first action is the call to action. */
  readonly actions: readonly EmptyStateAction[];
}

const openSettings = (): EmptyStateAction => ({
  kind: "open-settings",
  label: m.welcome_action_open_settings(),
});

function onlineEmptyState(status: OnlineLibraryStatus): EmptyState {
  if (status.kind === "no-key")
    return {
      title: m.library_view_online_no_key(),
      body: m.library_view_online_no_key_body(),
      actions: [{ kind: "open-key", label: m.library_view_sync_add_key() }],
    };
  const problem =
    status.kind === "running" ? status.sync.problem?._tag : undefined;
  return {
    title: m.library_view_online_unavailable(),
    body: statusText(status, formatSyncTime),
    actions: [
      problem === "key-invalid" || problem === "no-access"
        ? { kind: "open-key", label: m.library_view_sync_check_key() }
        : openSettings(),
    ],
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
    actions: [
      { kind: "locate-zotero", label: m.library_view_locate() },
      openSettings(),
    ],
  }));
}
