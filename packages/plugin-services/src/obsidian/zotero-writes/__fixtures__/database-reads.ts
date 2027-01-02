import { Effect, Layer } from "effect";

import type { ZoteroDatabaseIdentity } from "@zotlit/db";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

type Snapshot = ZoteroReads["Service"]["snapshot"];

export const databaseOf = (identity: ZoteroDatabaseIdentity): Snapshot =>
  Effect.succeed(
    Object.assign(
      stubService<Effect.Success<Snapshot>>("ZoteroReadsSnapshot", {}),
      { DatabaseIdentity: () => Effect.succeed(identity) },
    ),
  );

export const layerDatabaseReads = (snapshot: Snapshot) =>
  Layer.mock(ZoteroReads, {
    reads: stubService<ZoteroReadsApi>("Reads", {}),
    snapshot,
  });
