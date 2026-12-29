import { Effect, Option, Stream } from "effect";

import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { AttachmentAccess } from "./service.ts";
import type { PresentZotero } from "./unsent-library.ts";

import { onlineCapabilityOf } from "#obsidian/annotation-repository/capability.ts";

export type OnlineLibrary = Pick<
  LibrarySource["Service"],
  "access" | "accessChanges" | "accessAnswers" | "checkAccess" | "webApi"
>;

export const onlineEditAccess = ({
  access,
  accessChanges,
  checkAccess,
}: OnlineLibrary): AttachmentAccess => ({
  capabilityOf: (attachmentKey) => {
    const groupID = parseIndexedKey(attachmentKey)?.groupID ?? null;
    return Effect.map(access, (now) => onlineCapabilityOf(now, groupID));
  },
  capability: Effect.map(access, (now) => onlineCapabilityOf(now, null)),
  changes: Stream.map(accessChanges, () => undefined),
  check: Effect.asVoid(checkAccess),
});

export const presentOnlineZotero = ({
  access,
  askAccess,
}: Pick<LibrarySource["Service"], "access" | "askAccess">): PresentZotero => ({
  source: "web-api",
  target: Effect.map(access, (now) =>
    now.kind === "known" ? Option.some(now.access.userID) : Option.none(),
  ),
  targetChanges: Stream.empty,
  hasLeftGroup: (groupID) =>
    Effect.map(
      access,
      (now) => now.kind === "known" && !now.access.groups[groupID],
    ),
  allowEditing: askAccess(() => Effect.void).pipe(
    Effect.catch((error) =>
      Effect.logWarning("The account page did not open", error),
    ),
  ),
});
