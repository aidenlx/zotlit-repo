import type {
  CslStyleRequest,
  ResolvedCslStyle,
} from "#core/pandoc/csl-style.ts";
import { Context, Effect, Layer, Option, Stream } from "effect";

export class CitationStyles extends Context.Service<
  CitationStyles,
  {
    readonly resolve: (
      request: CslStyleRequest,
    ) => Effect.Effect<ResolvedCslStyle>;
    readonly changes: Stream.Stream<void>;
    readonly choose: Option.Option<() => void>;
  }
>()("zotlit/pandoc/CitationStyles") {}

export const layerDefaultCitationStyle = Layer.succeed(
  CitationStyles,
  CitationStyles.of({
    resolve: Effect.fn("CitationStyles.resolve")(({ locale }) =>
      Effect.succeed({ kind: "default", locale: locale ?? undefined }),
    ),
    changes: Stream.never,
    choose: Option.none(),
  }),
);
