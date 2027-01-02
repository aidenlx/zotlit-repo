import { Effect, Schema } from "effect";
import { RpcWorker } from "effect/rpc";

import { entryContent } from "@zotlit/resource-pack/reader.ts";

import { BlocksSchema } from "./ast-schema.ts";
import type { Citeproc, CiteprocAnswer } from "./citeproc.ts";
import { loadCiteproc } from "./citeproc.ts";
import {
  CitationChanges,
  CitationEngineError,
  CitationEngineInit,
  CitationEngineRpc,
} from "./rpc.ts";

const checkAnswer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ blocks: BlocksSchema })),
);
const readChanges = Schema.decodeUnknownEffect(
  Schema.fromJsonString(CitationChanges),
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
      const invoke = Effect.fnUntraced(function* (
        call: (citeproc: Citeproc) => CiteprocAnswer,
      ) {
        const citeproc = yield* loaded;
        const answer = yield* Effect.try({
          try: () => call(citeproc),
          catch: (error) => crashed(error),
        });
        if (answer.kind === "refused")
          return yield* CitationEngineError.make(answer);
        return answer.json;
      });
      const render = Effect.fnUntraced(function* (
        call: (citeproc: Citeproc) => CiteprocAnswer,
      ) {
        const json = yield* invoke(call);
        yield* checkAnswer(json).pipe(
          Effect.mapError((error) => crashed(error)),
        );
        return json;
      });
      let revision = 0;
      const edit = Effect.fnUntraced(function* (
        request: Parameters<Citeproc["editSession"]>[0],
      ) {
        const json = yield* invoke((citeproc) => citeproc.editSession(request));
        const changes = yield* readChanges(json).pipe(
          Effect.mapError((error) => crashed(error)),
        );
        return { revision, changes };
      });
      return CitationEngineRpc.of({
        OpenSession: Effect.fnUntraced(function* (request) {
          revision++;
          yield* invoke((citeproc) => citeproc.openSession(request));
          return yield* edit({ at: 0, remove: 0 });
        }),
        EditSession: Effect.fnUntraced(function* (request) {
          if (revision === 0 || request.revision !== revision) return null;
          revision++;
          return yield* edit(request);
        }),
        RenderBibliography: ({ items, style, locale }) =>
          render((citeproc) => citeproc.bibliography(items, style, locale)),
        RenderCitations: (request) =>
          render((citeproc) => citeproc.citations(request)),
      });
    }),
  );
