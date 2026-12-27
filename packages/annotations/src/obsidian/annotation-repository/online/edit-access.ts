import { Effect, Stream } from "effect";

import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";

import type { OnlineEditAccess } from "./service.ts";

import { onlineCapabilityOf } from "#obsidian/annotation-repository/capability.ts";

export type OnlineLibrary = Pick<
  LibrarySource["Service"],
  "access" | "accessChanges" | "accessAnswers" | "checkAccess" | "webApi"
>;

export const onlineEditAccess = ({
  access,
  accessChanges,
  checkAccess,
}: OnlineLibrary): OnlineEditAccess => ({
  capabilityOf: (groupID) =>
    Effect.map(access, (now) => onlineCapabilityOf(now, groupID)),
  changes: Stream.map(accessChanges, () => undefined),
  check: Effect.asVoid(checkAccess),
});
