import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import type {
  EditAccess,
  LibraryAccess,
  OnlineAccess,
} from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import { editingGiven } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import type { OnlineLibraryStatus } from "@zotlit/plugin-services/obsidian/library-source/status.ts";

interface Libraries {
  readonly personal: boolean;
  readonly notes: boolean;
  readonly groupCount: number;
}

const groupsWith = ({ groups }: OnlineAccess, access: LibraryAccess): number =>
  Object.values(groups).filter((given) => given === access).length;

const librariesWith = (
  access: OnlineAccess,
  wanted: LibraryAccess,
): Libraries => ({
  personal: access.library?.access === wanted,
  notes: false,
  groupCount: groupsWith(access, wanted),
});

export const withoutPermission = (access: OnlineAccess): Libraries =>
  librariesWith(access, "no-permission");

export type OnlineEditing =
  | { readonly kind: "blocked"; readonly problem: string }
  | { readonly kind: "checking" }
  | { readonly kind: "unknown" }
  | {
      readonly kind: "known";
      readonly ownKey: boolean;
      readonly entry: "allow-editing" | "change-access";
      readonly read: Libraries;
      readonly edit: Libraries;
      readonly withoutPermission: Libraries;
      readonly readOnlyGroups: number;
    };

export function onlineEditingOf(facts: {
  readonly status: OnlineLibraryStatus;
  readonly access: EditAccess;
  readonly checking: boolean;
}): OnlineEditing {
  const { status } = facts;
  if (facts.access.kind === "blocked") return facts.access;
  if (facts.access.kind === "unknown") {
    const syncs = status.kind === "running" && status.sync.syncing;
    const checking = facts.checking || status.kind === "starting" || syncs;
    return { kind: checking ? "checking" : "unknown" };
  }
  const { access } = facts.access;
  return {
    kind: "known",
    ownKey: status.kind === "running" && !status.fromAccount,
    entry: editingGiven(access) === "all" ? "change-access" : "allow-editing",
    read: {
      personal: access.library !== null,
      notes: access.library?.notes === true,
      groupCount: Object.keys(access.groups).length,
    },
    edit: librariesWith(access, "edit"),
    withoutPermission: withoutPermission(access),
    readOnlyGroups: groupsWith(access, "group-read-only"),
  };
}

export function librariesText({
  personal,
  notes,
  groupCount,
}: Libraries): string {
  return new Intl.ListFormat(runtime.getLocale()).format([
    ...(personal ? [m.settings_online_editing_library()] : []),
    ...(notes ? [m.settings_online_editing_notes()] : []),
    ...(groupCount > 0
      ? [m.settings_online_editing_groups({ count: groupCount })]
      : []),
  ]);
}

export function onlineEditingLines(editing: OnlineEditing): string[] {
  switch (editing.kind) {
    case "blocked":
      return [editing.problem];
    case "checking":
      return [m.capability_probing()];
    case "unknown":
      return [m.capability_zotero_unavailable()];
    case "known": {
      const { read, edit, readOnlyGroups, ownKey, entry } = editing;
      const listed = (
        libraries: Libraries,
        line: (inputs: { libraries: string }) => string,
      ) => {
        const text = librariesText(libraries);
        return text ? [line({ libraries: text })] : [];
      };
      return [
        ...listed(read, m.settings_online_editing_read),
        ...listed(edit, m.settings_online_editing_edit),
        ...listed(
          editing.withoutPermission,
          m.settings_online_editing_no_permission,
        ),
        ...(readOnlyGroups > 0
          ? [
              m.settings_online_editing_group_read_only({
                count: readOnlyGroups,
              }),
            ]
          : []),
        ...(ownKey && entry === "allow-editing"
          ? [m.settings_online_editing_own_key()]
          : []),
      ];
    }
  }
}
