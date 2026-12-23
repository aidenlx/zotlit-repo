import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import type {
  LibraryAccess,
  OnlineAccess,
} from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import { editingGiven } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import type { OnlineLibraryStatus } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { accountStepOf } from "@zotlit/plugin-services/obsidian/library-source/status.ts";

interface Libraries {
  readonly personal: boolean;
  readonly notes: boolean;
  /** How many group libraries. */
  readonly groups: number;
}

const groupsWith = ({ groups }: OnlineAccess, access: LibraryAccess): number =>
  Object.values(groups).filter((given) => given === access).length;

const librariesWith = (
  access: OnlineAccess,
  wanted: LibraryAccess,
): Libraries => ({
  personal: access.library?.access === wanted,
  notes: false,
  groups: groupsWith(access, wanted),
});

export const withoutPermission = (access: OnlineAccess): Libraries =>
  librariesWith(access, "no-permission");

export type OnlineEditing =
  | { readonly kind: "not-connected" }
  | { readonly kind: "checking" }
  | { readonly kind: "unknown" }
  | {
      readonly kind: "known";
      readonly ownKey: boolean;
      /** The entry stays when there is nothing left to ask for. */
      readonly entry: "allow-editing" | "change-access";
      readonly read: Libraries;
      readonly edit: Libraries;
      readonly withoutPermission: Libraries;
      readonly readOnlyGroups: number;
    };

export function onlineEditingOf(facts: {
  readonly status: OnlineLibraryStatus;
  readonly access: OnlineAccess | null;
  readonly checking: boolean;
}): OnlineEditing {
  const { status, access, checking } = facts;
  if (status.kind === "starting") return { kind: "checking" };
  if (status.kind !== "running" || accountStepOf(status) !== null)
    return { kind: "not-connected" };
  if (access === null) return { kind: checking ? "checking" : "unknown" };
  return {
    kind: "known",
    ownKey: !status.fromAccount,
    entry: editingGiven(access) === "all" ? "change-access" : "allow-editing",
    read: {
      personal: access.library !== null,
      notes: access.library?.notes === true,
      groups: Object.keys(access.groups).length,
    },
    edit: librariesWith(access, "edit"),
    withoutPermission: withoutPermission(access),
    readOnlyGroups: groupsWith(access, "group-read-only"),
  };
}

export function librariesText({ personal, notes, groups }: Libraries): string {
  return new Intl.ListFormat(runtime.getLocale()).format([
    ...(personal ? [m.settings_online_editing_library()] : []),
    ...(notes ? [m.settings_online_editing_notes()] : []),
    ...(groups > 0
      ? [m.settings_online_editing_groups({ count: groups })]
      : []),
  ]);
}

export function onlineEditingLines(editing: OnlineEditing): string[] {
  switch (editing.kind) {
    case "not-connected":
      return [m.settings_online_editing_not_connected()];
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
