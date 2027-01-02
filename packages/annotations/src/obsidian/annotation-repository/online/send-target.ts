import type { SenderAnswer } from "#core/unsent-annotation/delivery.ts";
import type { Effect, Stream } from "effect";
import type { HttpClient } from "effect/http";

import type { ZoteroConnection } from "@zotlit/plugin-services/obsidian/zotero-writes/connection.ts";

export interface SendTarget {
  readonly connection: Effect.Effect<
    ZoteroConnection | null,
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
