import { Duration, Effect, Exit, Layer, Schema } from "effect";

import { PdfOutliner } from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import type { GeneratedEntry } from "@zotlit/pdf-outline";
import { makeOutliner } from "@zotlit/pdf-outline/client/outliner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import type { OutlineNode } from "@zotlit/shared/document-view";

class OutlineModelUnavailable extends Schema.TaggedError<
  OutlineModelUnavailable,
  { readonly brand: unique symbol }
>()("OutlineModelUnavailable", {}) {}

const nodeOf = ({
  title,
  level,
  pageIndex,
  top,
}: GeneratedEntry): OutlineNode => ({
  title,
  level,
  target: { kind: "pdf", pageIndex, top },
});

const keepOnlyFailure = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isSuccess(exit) ? Duration.zero : Duration.infinity;

export const layerPdfOutliner = (workerScript: PackScript) =>
  Layer.effect(
    PdfOutliner,
    Effect.gen(function* () {
      const pack = (yield* ResourcePackPlatform).core;
      const readEntry = Effect.fnUntraced(function* (name: string) {
        const location = yield* pack.locate;
        if (location === null)
          return yield* Effect.fail({ kind: "pack-absent" } as const);
        const read = yield* pack.readEntry(location, name);
        return read.ok ? read.bytes : yield* Effect.fail(read.failure);
      });
      const [modelFiles, forgetFailure] = yield* Effect.all(
        {
          wasm: readEntry("pdf-outline-runtime"),
          net: readEntry("pdf-outline-net"),
          tree: readEntry("pdf-outline-tree"),
        },
        { concurrency: 1 },
      ).pipe(
        Effect.catch((failure) =>
          Effect.logDebug("The Resource Pack gave no outline model").pipe(
            Effect.annotateLogs({ failure }),
            Effect.andThen(Effect.fail(OutlineModelUnavailable.make({}))),
          ),
        ),
        Effect.cachedInvalidateWithTTL(keepOnlyFailure),
      );
      yield* forkEach(pack.changes, () => forgetFailure);
      const outliner = yield* makeOutliner({
        workerSource: pack
          .readScript(workerScript)
          .pipe(
            Effect.catchTag("PackScriptRefused", (refused) =>
              Effect.logDebug("The Resource Pack gave no outline worker").pipe(
                Effect.annotateLogs({ status: refused.status }),
                Effect.andThen(Effect.fail(OutlineModelUnavailable.make({}))),
              ),
            ),
          ),
        modelFiles,
      });
      return PdfOutliner.of({
        generate: Effect.fn("PdfOutliner.generate")((key, source) =>
          outliner
            .generate(
              key,
              Effect.mapError(
                source,
                (error) => ({ _tag: "SourceFailed", error }) as const,
              ),
            )
            .pipe(
              Effect.map((entries) => entries.map(nodeOf)),
              Effect.catchTags({
                SourceFailed: ({ error }) => Effect.fail(error),
                OutlineModelUnavailable: () => Effect.succeed(null),
                OutlineFailed: (error) =>
                  Effect.logWarning(
                    "The outline of a PDF could not be made",
                  ).pipe(
                    Effect.annotateLogs({ problem: error.message, error }),
                    Effect.as(null),
                  ),
              }),
            ),
        ),
      });
    }).pipe(withLogCategory("pdf-outline")),
  );
