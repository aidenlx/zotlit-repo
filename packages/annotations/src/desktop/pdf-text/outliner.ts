import { Context, Duration, Effect, Exit, Layer, Schema } from "effect";

import type { Outliner } from "@zotlit/pdf-outline/client/outliner.ts";
import { makeOutliner } from "@zotlit/pdf-outline/client/outliner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

export class OutlineModelUnavailable extends Schema.TaggedError<
  OutlineModelUnavailable,
  { readonly brand: unique symbol }
>()("OutlineModelUnavailable", {}) {}

export class PdfOutliner extends Context.Service<
  PdfOutliner,
  Outliner<OutlineModelUnavailable>
>()("zotlit/annotations/PdfOutliner") {}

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
      return PdfOutliner.of(outliner);
    }).pipe(withLogCategory("pdf-outline")),
  );
