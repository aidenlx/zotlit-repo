import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import { DateTime, Effect, Stream, SubscriptionRef } from "effect";

import type { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { LocalRows } from "./local-rows.ts";
import type { AttachmentAccess } from "./service.ts";
import type { PresentZotero } from "./unsent-library.ts";

import { editingCapabilityOf } from "#obsidian/annotation-repository/capability.ts";

/** `serverID`: `null` for the database of a Zotero that takes no writes. */
function whileChangesWait(
  inZotero: EditingCapability,
  serverID: string | null,
): EditingCapability {
  switch (inZotero.kind) {
    case "writable":
      return inZotero;
    case "authorization-required":
    case "authorizing":
    case "cooldown":
      return { kind: "writable", missing: "no-write-access" };
    case "read-only": {
      const isAwaited =
        inZotero.reason === "probing" ||
        inZotero.reason === "zotero-unavailable";
      return isAwaited && serverID !== null ? { kind: "writable" } : inZotero;
    }
  }
}

export const localEditAccess = (
  api: ZoteroLocalApi["Service"],
  rows: Pick<LocalRows, "databaseServerID">,
): AttachmentAccess => {
  const inZotero = Effect.fnUntraced(function* (attachmentKey: string | null) {
    const state = yield* api.state;
    const writes = yield* api.writeStateFor(attachmentKey);
    const now = yield* DateTime.now;
    return editingCapabilityOf(state, writes, now);
  });
  return {
    capabilityOf: Effect.fnUntraced(
      function* (attachmentKey): Effect.fn.Return<EditingCapability> {
        const serverID = yield* SubscriptionRef.get(rows.databaseServerID);
        const running = yield* api.demandSource;
        if (running && running.serverID !== serverID)
          return { kind: "read-only", reason: "server-changed" };
        const capability = yield* inZotero(attachmentKey);
        return whileChangesWait(capability, serverID);
      },
    ),
    capability: inZotero(null),
    changes: Stream.merge(api.capabilityChanges, api.changes).pipe(
      Stream.merge(api.writeRefusalsRetired),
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

export const presentLocalZotero = (
  api: Pick<ZoteroLocalApi["Service"], "authorize">,
  { databaseServerID }: Pick<LocalRows, "databaseServerID">,
  { reads }: Pick<ZoteroReads["Service"], "reads">,
): PresentZotero => ({
  target: Effect.gen(function* () {
    const known = yield* SubscriptionRef.get(databaseServerID);
    return known ?? (yield* reads.DatabaseIdentity({})).serverID;
  }).pipe(Effect.orElseSucceed(() => null)),
  targetChanges: SubscriptionRef.changes(databaseServerID),
  hasLeftGroup: () => Effect.succeed(false),
  allowEditing: Effect.asVoid(api.authorize),
});
