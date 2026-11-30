import { Context, Effect, Layer, Stream } from "effect";
import type { Scope } from "effect";

import { layerZoteroReads, ZoteroReads } from "#client/service.ts";
import type { ZoteroReadsState } from "#client/service.ts";
import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { Connection } from "#worker/connection.ts";

export function fedReads(
  connection: Connection["Service"],
  scope: Scope.Scope,
) {
  const client = {
    Changes: () => connection.changes,
    Libraries: () => Effect.void,
  } as unknown as ZoteroReadsClient;
  return Effect.map(
    Layer.buildWithScope(layerZoteroReads(Effect.succeed(client)), scope),
    (context) => Context.get(context, ZoteroReads),
  );
}

export function settlesOn(
  reads: ZoteroReads["Service"],
  state: ZoteroReadsState["state"],
) {
  return reads.changes.pipe(
    Stream.filter((now) => now.state === state),
    Stream.runHead,
    Effect.timeout("2 seconds"),
    Effect.mapError(
      () =>
        new Error(
          `The change feed through the client reducer never reached "${state}"`,
        ),
    ),
    Effect.orDie,
    Effect.asVoid,
  );
}
