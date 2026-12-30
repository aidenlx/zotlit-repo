import type {
  CslStyleRequest,
  ResolvedCslStyle,
} from "#core/pandoc/csl-style.ts";
import type { Effect, Stream } from "effect";
import { Context } from "effect";

export class CitationStyles extends Context.Service<
  CitationStyles,
  {
    readonly resolve: (
      request: CslStyleRequest,
    ) => Effect.Effect<ResolvedCslStyle>;
    readonly changes: Stream.Stream<void>;
  }
>()("zotlit/pandoc/CitationStyles") {}
