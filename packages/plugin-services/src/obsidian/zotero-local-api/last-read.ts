import type { DateTime } from "effect";
import { Effect } from "effect";

import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { ZoteroLocalApi } from "./service.ts";

const skipped = (attachmentKey: string, reason: string) =>
  Effect.logTrace("Read write-back skipped").pipe(
    Effect.annotateLogs({ attachmentKey, reason }),
  );

const stateAfterProbe = (api: ZoteroLocalApi["Service"]) =>
  Effect.filterOrElse(
    api.state,
    (held) => held.kind === "available",
    () => Effect.andThen(api.probe, api.state),
  );

export const writeReadUse = Effect.fn("writeReadUse")(function* ({
  attachmentKey,
  instant,
  serverID: resolvedServerID,
}: {
  attachmentKey: string;
  instant: DateTime.Utc;
  serverID: string | null;
}) {
  const api = yield* ZoteroLocalApi;
  const reads = yield* ZoteroReads;
  const parsed = parseIndexedKey(attachmentKey);
  if (!parsed || parsed.groupID !== null) {
    return yield* skipped(
      attachmentKey,
      !parsed ? "invalid attachment" : "group attachment",
    );
  }
  if (resolvedServerID === null) {
    return yield* skipped(attachmentKey, "resolved source differs");
  }
  yield* Effect.gen(function* () {
    const state = yield* stateAfterProbe(api);
    if (state.kind !== "available" || !state.authorized) {
      return yield* skipped(
        attachmentKey,
        state.kind !== "available" ? "unavailable" : "unauthorized",
      );
    }
    if (resolvedServerID !== state.source.serverID) {
      return yield* skipped(attachmentKey, "resolved source differs");
    }
    const { serverID } = yield* Effect.scoped(
      Effect.flatMap(reads.snapshot, (snapshot) =>
        snapshot.DatabaseIdentity({}),
      ),
    );
    if (serverID !== resolvedServerID) {
      return yield* skipped(attachmentKey, "current database differs");
    }
    yield* api.writeLastRead(attachmentKey, serverID, instant);
  }).pipe(
    recover(
      (cause) =>
        Effect.logDebug("Could not write this read Use to Zotero", cause).pipe(
          Effect.annotateLogs({ attachmentKey }),
        ),
      Effect.void,
    ),
  );
}, withLogCategory("last-read"));
