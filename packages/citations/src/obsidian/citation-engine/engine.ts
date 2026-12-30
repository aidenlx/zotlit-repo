import type {
  BibliographyEntry,
  RenderedCitation,
} from "#core/pandoc/rendered.ts";
import type { Duration, Scope } from "effect";
import { Effect, RcRef, Schema, Semaphore } from "effect";
import type { RpcClientError } from "effect/rpc";

import type { CslItemData } from "@zotlit/db";

import type {
  CitationWorkerClient,
  CitationWorkerOptions,
} from "./worker-host.ts";
import { startCitationWorker } from "./worker-host.ts";

import { BlocksSchema } from "#core/pandoc/ast-schema.ts";
import {
  bibliographyEntries,
  renderedCitations,
} from "#core/pandoc/rendered.ts";
import { CitationEngineError } from "#worker/citation-engine/rpc.ts";

export type CitationStyle =
  | { readonly kind: "default" }
  | { readonly kind: "xml"; readonly xml: string };

export interface FormatRequest {
  readonly items: readonly CslItemData[];
  readonly style: CitationStyle;
  readonly locale?: string | undefined;
}

export interface CitationsRequest extends FormatRequest {
  readonly citations: readonly string[];
}

export interface CitationEngineApi<E> {
  readonly bibliography: (
    request: FormatRequest,
  ) => Effect.Effect<readonly BibliographyEntry[], E | CitationEngineError>;
  readonly citations: (
    request: CitationsRequest,
  ) => Effect.Effect<readonly RenderedCitation[], E | CitationEngineError>;
}

export interface CitationEngineOptions<E> extends Pick<
  CitationWorkerOptions,
  "spawn"
> {
  readonly workerSource: Effect.Effect<BlobPart, E>;
  readonly module: Effect.Effect<Uint8Array<ArrayBuffer>, E>;
  readonly idleTimeToLive: Duration.Input;
}

const decodeAnswer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ blocks: BlocksSchema })),
);

const textsOf = ({ items, style, locale }: FormatRequest) => ({
  items: JSON.stringify(items),
  style: style.kind === "xml" ? style.xml : undefined,
  locale,
});

export const makeCitationEngine = Effect.fnUntraced(function* <E>({
  workerSource,
  module,
  idleTimeToLive,
  spawn,
}: CitationEngineOptions<E>): Effect.fn.Return<
  CitationEngineApi<E>,
  never,
  Scope.Scope
> {
  const workers = yield* RcRef.make({
    acquire: Effect.gen(function* () {
      const source = yield* workerSource;
      return yield* startCitationWorker({
        source,
        module: yield* module,
        spawn,
      });
    }),
    idleTimeToLive,
  });
  const queue = yield* Semaphore.make(1);
  const blocksOf = (
    call: (
      worker: CitationWorkerClient,
    ) => Effect.Effect<
      string,
      CitationEngineError | RpcClientError.RpcClientError
    >,
  ) =>
    RcRef.get(workers).pipe(
      Effect.flatMap((worker) =>
        call(worker).pipe(
          Effect.flatMap((json) => decodeAnswer(json)),
          Effect.catchTag(["RpcClientError", "SchemaError"], (error) =>
            CitationEngineError.make({
              kind: "crashed",
              message: error.message,
            }),
          ),
          Effect.tapError(({ kind }) =>
            kind === "crashed" ? RcRef.invalidate(workers) : Effect.void,
          ),
        ),
      ),
      Effect.scoped,
      queue.withPermits(1),
      Effect.map(({ blocks }) => blocks),
    );
  return {
    bibliography: (request) =>
      blocksOf((worker) => worker.RenderBibliography(textsOf(request))).pipe(
        Effect.map((blocks) => bibliographyEntries(blocks)),
      ),
    citations: Effect.fnUntraced(function* (request) {
      const { citations } = request;
      const blocks = yield* blocksOf((worker) =>
        worker.RenderCitations({
          markdown: citations.join("\n\n"),
          ...textsOf(request),
        }),
      );
      const rendered = renderedCitations(blocks);
      if (rendered.length !== citations.length)
        return yield* CitationEngineError.make({
          kind: "refused",
          message: `Pandoc formatted ${rendered.length} of ${citations.length} citations`,
        });
      return rendered;
    }),
  };
});
