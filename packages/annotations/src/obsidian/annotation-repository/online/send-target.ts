import type { SenderAnswer } from "#core/unsent-annotation/delivery.ts";
import type { Target } from "#core/unsent-annotation/model.ts";
import type { Effect, Stream } from "effect";
import type { HttpClient } from "effect/http";

import type { ZoteroRequests } from "./zotero-requests.ts";

export interface SendTarget {
  readonly connection: Effect.Effect<
    { readonly target: Target; readonly requests: ZoteroRequests } | null,
    never,
    HttpClient.HttpClient
  >;
  readonly answers: Stream.Stream<SenderAnswer>;
  readonly check: Effect.Effect<SenderAnswer | null>;
  readonly wakes: Stream.Stream<unknown>;
  readonly arrivesWithinMs: number;
  /** Zotero deletes again what comes back under the key of a deleted annotation. */
  readonly restoresUnderNewKey: boolean;
}
