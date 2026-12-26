import { Effect, Layer } from "effect";

import { PdfOutliner } from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import type { GeneratedEntry } from "@zotlit/pdf-outline";
import { makeOutliner } from "@zotlit/pdf-outline/client/outliner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { PackEntry } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
import { makePackEntry } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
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
      const entryOf = (source: string | PackScript, label: string) =>
        makePackEntry({
          pack: "core",
          source,
          label,
          logCategory: ["pdf-outline"],
        });
      const worker = yield* entryOf(workerScript, "outline worker");
      const wasm = yield* entryOf("pdf-outline-runtime", "outline runtime");
      const net = yield* entryOf("pdf-outline-net", "outline net");
      const tree = yield* entryOf("pdf-outline-tree", "outline tree");
      const bytesOf = ({ read }: PackEntry) =>
        Effect.map(read, ({ bytes }) => bytes);
      const outliner = yield* makeOutliner({
        workerSource: bytesOf(worker),
        modelFiles: Effect.all(
          { wasm: bytesOf(wasm), net: bytesOf(net), tree: bytesOf(tree) },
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
                PackEntryRefused: () => Effect.succeed(null),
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
