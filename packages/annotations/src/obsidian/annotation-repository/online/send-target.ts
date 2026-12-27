import type { Target } from "#core/unsent-annotation/model.ts";
import type { Effect, Stream } from "effect";
import type { HttpClient } from "effect/http";

import type { AccessAnswer } from "@zotlit/plugin-services/core/library-source/access.ts";

import type { acceptedText } from "./units.ts";
import type { ZoteroRequests } from "./zotero-requests.ts";

export interface SendTarget {
  readonly connection: Effect.Effect<
    { readonly target: Target; readonly requests: ZoteroRequests } | null,
    never,
    HttpClient.HttpClient
  >;
  readonly answers: Stream.Stream<AccessAnswer>;
  readonly check: Effect.Effect<AccessAnswer | null>;
  readonly wakes: Stream.Stream<unknown>;
  readonly acceptedText: typeof acceptedText;
  readonly waitBeforeReadMs: number;
  readonly restoreNeedsNewKey: boolean;
}
