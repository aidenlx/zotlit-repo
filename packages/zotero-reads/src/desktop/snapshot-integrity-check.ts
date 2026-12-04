import { Effect, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { DatabaseSync } from "node:sqlite";

import { DbUnavailable } from "#contract/db-unavailable.ts";

export type SnapshotCheck = "quick" | "full";

export const SnapshotIntegrity = RpcGroup.make(
  Rpc.make("Check", {
    payload: { path: Schema.String, check: Schema.Literals(["quick", "full"]) },
    error: DbUnavailable,
  }),
);

export function snapshotFailure(error: unknown): DbUnavailable {
  return DbUnavailable.make({
    message: error instanceof Error ? error.message : String(error),
  });
}

export const verifySnapshotInProcess = Effect.fnUntraced(function* (
  path: string,
  check: SnapshotCheck,
): Effect.fn.Return<void, DbUnavailable> {
  const result = yield* Effect.try({
    try: () => {
      using sqlite = new DatabaseSync(path, {
        readOnly: true,
        timeout: 1_000,
      });
      const row = sqlite
        .prepare(
          check === "quick" ? "PRAGMA quick_check" : "PRAGMA integrity_check",
        )
        .get();
      return row && Object.values(row)[0];
    },
    catch: snapshotFailure,
  });
  if (result !== "ok")
    return yield* DbUnavailable.make({
      message: "SQLite rejected the database read snapshot",
    });
});
