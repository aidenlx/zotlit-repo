import { Effect, Layer } from "effect";

import { PdfOutliner } from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import type { GeneratedEntry } from "@zotlit/pdf-outline";
import { makeOutliner } from "@zotlit/pdf-outline/client/outliner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { coreEntry } from "@zotlit/plugin-services/obsidian/managed-binary/core-entry.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import type { OutlineNode } from "@zotlit/shared/document-view";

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

export const layerPdfOutliner = (workerScript: PackScript) =>
  Layer.effect(
    PdfOutliner,
    Effect.gen(function* () {
      const { core } = yield* ResourcePackPlatform;
      const bytesOf = (source: string | PackScript, label: string) =>
        Effect.map(
          coreEntry(core, { source, label, logCategory: ["pdf-outline"] }),
          ({ bytes }) => bytes,
        );
      const outliner = yield* makeOutliner({
        workerSource: bytesOf(workerScript, "outline worker"),
        modelFiles: Effect.all(
          {
            wasm: bytesOf("pdf-outline-runtime", "outline runtime"),
            net: bytesOf("pdf-outline-net", "outline net"),
            tree: bytesOf("pdf-outline-tree", "outline tree"),
          },
          { concurrency: 1 },
        ),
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
                CorePackDamaged: () => Effect.succeed(null),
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
