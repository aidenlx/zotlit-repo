import type { CitationGroup } from "#core/pandoc/citations.ts";
import type {
  BibliographyEntry,
  RenderedCitation,
} from "#core/pandoc/rendered.ts";
import type { Blocks, Pandoc } from "#worker/citation-engine/ast.ts";
import type { Scope } from "effect";
import { Duration, Effect, RcRef, Semaphore } from "effect";
import type { RpcClientError } from "effect/rpc";

import type { CslItemData } from "@zotlit/db";

import { makeNoteSession } from "./session.ts";
import type {
  CitationWorkerClient,
  CitationWorkerOptions,
} from "./worker-host.ts";
import { startCitationWorker } from "./worker-host.ts";

import { citationBlock } from "#core/pandoc/citations.ts";
import {
  citeprocItemsJson,
  needsDirectCslDates,
} from "#core/pandoc/citeproc-date.ts";
import { styleUsesEntrySerials } from "#core/pandoc/csl-style.ts";
import { citationJson } from "#core/pandoc/locator.ts";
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
  readonly notePath?: string | undefined;
  readonly includeBibliography?: boolean;
  readonly hasEntryOrder?: boolean;
  readonly citations: readonly CitationGroup[];
}

export interface CitationEngineApi<E> {
  readonly bibliography: (
    request: FormatRequest,
  ) => Effect.Effect<readonly BibliographyEntry[], E | CitationEngineError>;
  readonly citations: (request: CitationsRequest) => Effect.Effect<
    {
      readonly citations: readonly RenderedCitation[];
      readonly entryOrder?: readonly string[];
      readonly entries: readonly BibliographyEntry[];
    },
    E | CitationEngineError
  >;
}

export interface CitationEngineOptions<E> extends Pick<
  CitationWorkerOptions,
  "spawn"
> {
  readonly workerSource: Effect.Effect<BlobPart, E>;
  readonly packedModule: Effect.Effect<Uint8Array<ArrayBuffer>, E>;
  readonly idleTimeToLive: Duration.Input;
}

const CALL_LIMIT = Duration.seconds(10);

const textsOf = ({ items, style, locale }: FormatRequest) => ({
  items: citeprocItemsJson(items),
  style: style.kind === "xml" ? style.xml : undefined,
  locale,
});

export const makeCitationEngine = Effect.fnUntraced(function* <E>({
  workerSource,
  packedModule,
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
      const worker = yield* startCitationWorker({
        source,
        packedModule: yield* packedModule,
        spawn,
      });
      return { worker, session: makeNoteSession(worker) };
    }),
    idleTimeToLive,
  });
  const queue = yield* Semaphore.make(1);
  const blocksOf = (
    call: (
      worker: CitationWorkerClient,
      session: ReturnType<typeof makeNoteSession>,
    ) => Effect.Effect<
      string | Blocks,
      CitationEngineError | RpcClientError.RpcClientError
    >,
  ) =>
    RcRef.get(workers).pipe(
      Effect.flatMap(({ worker, session }) =>
        call(worker, session).pipe(
          Effect.timeoutOrElse({
            duration: CALL_LIMIT,
            orElse: () =>
              CitationEngineError.make({
                kind: "crashed",
                message: `The citation engine gave no answer in ${Duration.format(CALL_LIMIT)}`,
              }),
          }),
          Effect.catchTag("RpcClientError", (error) =>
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
      Effect.map((answer) =>
        typeof answer === "string"
          ? (JSON.parse(answer) as Pandoc).blocks
          : answer,
      ),
    );
  return {
    bibliography: (request) =>
      blocksOf((worker) => {
        const texts = textsOf(request);
        if (!request.items.some(needsDirectCslDates))
          return worker.RenderBibliography(texts);
        const blocks = request.items.map(({ id }) =>
          citationBlock([
            {
              citationId: id,
              citationPrefix: [],
              citationSuffix: [],
              citationMode: { t: "NormalCitation" },
              citationNoteNum: 0,
              citationHash: 0,
            },
          ]),
        );
        return worker.RenderCitations({
          ...texts,
          blocksJson: JSON.stringify(blocks),
          bibliography: "entries",
        });
      }).pipe(Effect.map((blocks) => bibliographyEntries(blocks))),
    citations: Effect.fnUntraced(function* (request) {
      const { citations, notePath } = request;
      const bibliography = request.includeBibliography
        ? "entries"
        : !request.hasEntryOrder &&
            request.style.kind === "xml" &&
            styleUsesEntrySerials(request.style.xml)
          ? "order"
          : undefined;
      const texts = textsOf(request);
      const blocks = yield* blocksOf((worker, session) =>
        notePath !== undefined &&
        bibliography === undefined &&
        citations.length > 0
          ? session({ notePath, ...texts, citations })
          : worker.RenderCitations({
              ...(bibliography === undefined ? {} : { bibliography }),
              blocksJson: citationJson(
                citations.map((group) => citationBlock(group)),
                texts.style,
                texts.locale,
              ),
              ...texts,
            }),
      );
      const rendered = renderedCitations(blocks);
      if (rendered.length !== citations.length)
        return yield* CitationEngineError.make({
          kind: "refused",
          message: `Pandoc formatted ${rendered.length} of ${citations.length} citations`,
        });
      const entries = bibliographyEntries(blocks);
      return bibliography === "order"
        ? {
            citations: rendered,
            entryOrder: entries.map(({ id }) => id),
            entries: [],
          }
        : { citations: rendered, entries };
    }),
  };
});
