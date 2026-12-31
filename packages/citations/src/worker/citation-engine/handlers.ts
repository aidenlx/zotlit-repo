import { Effect, Schema } from "effect";
import { RpcWorker } from "effect/rpc";

import { entryContent } from "@zotlit/resource-pack/reader.ts";

import { BlocksSchema } from "./ast-schema.ts";
import type { Citeproc, CiteprocAnswer } from "./citeproc.ts";
import { loadCiteproc } from "./citeproc.ts";
import {
  CitationEngineError,
  CitationEngineInit,
  CitationEngineRpc,
} from "./rpc.ts";

const checkAnswer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ blocks: BlocksSchema })),
);

const crashed = (cause: unknown) =>
  CitationEngineError.make({ kind: "crashed", message: String(cause) });

export const layerCitationEngineHandlers = (load = loadCiteproc) =>
  CitationEngineRpc.toLayer(
    Effect.gen(function* () {
      // The calls report a failed load: a worker that ends here answers none of them.
      const loaded = yield* RpcWorker.initialMessage(CitationEngineInit).pipe(
        Effect.flatMap(({ packedModule }) =>
          Effect.tryPromise({
            try: () => load(entryContent(packedModule)),
            catch: (error) => crashed(error),
          }),
        ),
        Effect.mapError((error) =>
          error._tag === "CitationEngineError" ? error : crashed(error),
        ),
        Effect.exit,
      );
      const render = Effect.fnUntraced(function* (
        call: (citeproc: Citeproc) => CiteprocAnswer,
      ) {
        const citeproc = yield* loaded;
        const answer = yield* Effect.try({
          try: () => call(citeproc),
          catch: (error) => crashed(error),
        });
        if (answer.kind === "refused")
          return yield* CitationEngineError.make(answer);
        yield* checkAnswer(answer.json).pipe(
          Effect.mapError((error) => crashed(error)),
        );
        return answer.json;
      });
      return CitationEngineRpc.of({
        RenderBibliography: ({ items, style, locale }) =>
          render((citeproc) => citeproc.bibliography(items, style, locale)),
        RenderCitations: ({ blocksJson, items, style, locale }) =>
          render((citeproc) =>
            citeproc.citations(blocksJson, items, style, locale),
          ),
      });
    }),
  );
