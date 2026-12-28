import { Effect, SubscriptionRef } from "effect";

import type { RowSource } from "./lists.ts";
import { replicaRows } from "./replica-rows.ts";

export interface LocalRows extends RowSource {
  readonly databaseServerID: SubscriptionRef.SubscriptionRef<string | null>;
}

export const localRows = Effect.gen(function* () {
  const rows = yield* replicaRows;
  const databaseServerID = yield* SubscriptionRef.make<string | null>(null);
  return { ...rows, databaseServerID } satisfies LocalRows;
});
