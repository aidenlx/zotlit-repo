import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import { DateTime, Effect, Stream, SubscriptionRef } from "effect";

import type {
  LocalApiState,
  ZoteroLocalApi,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { LocalRows } from "./local-rows.ts";
import type { AttachmentAccess } from "./service.ts";
import type { PresentZotero, LocalZoteroState } from "./unsent-library.ts";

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

const localZoteroOf = (now: LocalApiState): LocalZoteroState => {
  if (now.kind === "available")
    return { kind: "open", serverID: now.source.serverID };
  return now.kind === "unavailable" && now.failure.kind === "unreachable"
    ? { kind: "closed" }
    : { kind: "not-known" };
};

export const presentLocalZotero = (
  { reads, events }: Pick<ZoteroReads["Service"], "reads" | "events">,
  api: Pick<
    ZoteroLocalApi["Service"],
    "state" | "changes" | "capabilityChanges"
  >,
): PresentZotero => ({
  source: "file",
  target: Effect.option(
    Effect.map(reads.DatabaseIdentity({}), ({ serverID }) => serverID),
  ),
  localZotero: Effect.map(api.state, (now) => localZoteroOf(now)),
  changes: Stream.mergeAll(
    [changed({ events }), api.changes, api.capabilityChanges],
    { concurrency: "unbounded" },
  ),
  hasLeftGroup: () => Effect.succeed(false),
});
