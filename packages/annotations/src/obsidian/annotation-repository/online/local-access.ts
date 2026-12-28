import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import { DateTime, Effect, Stream, SubscriptionRef } from "effect";

import type {
  LocalApiState,
  WriteAuthorizationState,
  ZoteroLocalApi,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import type { LocalRows } from "./local-rows.ts";
import type { AttachmentAccess } from "./service.ts";

import { editingCapabilityOf } from "#obsidian/annotation-repository/capability.ts";

function localCapabilityOf(answer: {
  readonly state: LocalApiState;
  readonly writes: WriteAuthorizationState;
  readonly now: DateTime.Utc;
  /** Null for the database of a Zotero that takes no writes. */
  readonly serverID: string | null;
}): EditingCapability {
  const open = editingCapabilityOf(answer.state, answer.writes, answer.now);
  switch (open.kind) {
    case "writable":
      return open;
    case "authorization-required":
    case "authorizing":
    case "cooldown":
      return { kind: "writable", missing: "no-write-access" };
    case "read-only": {
      const isAwaited =
        open.reason === "probing" || open.reason === "zotero-unavailable";
      return isAwaited && answer.serverID !== null
        ? { kind: "writable" }
        : open;
    }
  }
}

export const localEditAccess = (
  api: ZoteroLocalApi["Service"],
  rows: Pick<LocalRows, "databaseServerID">,
): AttachmentAccess => {
  const capabilityOf = Effect.fnUntraced(function* (
    attachmentKey: string | null,
  ): Effect.fn.Return<EditingCapability> {
    const serverID = yield* SubscriptionRef.get(rows.databaseServerID);
    const running = yield* api.demandSource;
    if (attachmentKey !== null && running && running.serverID !== serverID)
      return { kind: "read-only", reason: "server-changed" };
    return localCapabilityOf({
      state: yield* api.state,
      writes: yield* api.writeStateFor(attachmentKey),
      now: yield* DateTime.now,
      serverID,
    });
  });
  return {
    capabilityOf,
    capability: capabilityOf(null),
    changes: Stream.merge(api.capabilityChanges, api.changes).pipe(
      Stream.merge(
        SubscriptionRef.changes(rows.databaseServerID).pipe(
          Stream.changes,
          Stream.drop(1),
          Stream.as(undefined),
        ),
      ),
    ),
    check: api.probe,
  };
};
