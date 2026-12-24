import { Effect, Layer, Queue, Scope, Stream } from "effect";

import type { GeneratedEntry } from "@zotlit/pdf-outline";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import type {
  OfferedOutlineItem,
  PdfReader,
  ReaderDocument,
  ReaderExtension,
} from "@zotlit/reader-api";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { PdfOutliner } from "./outliner.ts";

import { ATTACHMENT_SOURCE_OWNER } from "#obsidian/pdf-reader/attachment-source.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";
import {
  ReaderConnection,
  whileConnected,
} from "#obsidian/reader-connection/service.ts";

const INDEX_WAIT = "1 minute";

interface Node extends OfferedOutlineItem {
  readonly items: Node[];
}

function treeOf(
  entries: readonly GeneratedEntry[],
): readonly OfferedOutlineItem[] {
  const items: Node[] = [];
  const parents = [{ level: 0, items }];
  for (const { level, title, pageIndex, top } of entries) {
    while (parents.at(-1)!.level >= level) parents.pop();
    const node: Node = { title, pageIndex, top, items: [] };
    parents.at(-1)!.items.push(node);
    parents.push({ level, items: node.items });
  }
  return items;
}

const documentsOf = ({ document }: Pick<PdfReader, "document">) =>
  Stream.callback<ReaderDocument | null>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        Queue.offerUnsafe(queue, document.get());
        return document.subscribe((next) => Queue.offerUnsafe(queue, next));
      }),
      (unsubscribe) => Effect.sync(unsubscribe),
    ),
  );

/** Offers ZotLit Reader an outline for each open PDF of the library that has no bookmarks. */
export const layerGeneratedOutlines = Layer.effectDiscard(
  Effect.gen(function* () {
    const { reads } = yield* ZoteroReads;
    const reading = yield* PdfTextReading;
    const files = yield* AttachmentResolver;
    const outliner = yield* PdfOutliner;
    const connection = yield* ReaderConnection;
    const bridge = yield* scopedBridge;
    const connections = yield* Effect.flatMap(Effect.scope, (scope) =>
      Scope.fork(scope),
    );

    const outlineOf = Effect.fnUntraced(
      function* (attachmentKey: string) {
        const pdf = yield* reads.UnoutlinedPdf({ attachmentKey });
        if (pdf === null) return [];
        const entries = yield* outliner.generate(
          `${pdf.md5}-${pdf.textID}`,
          reads.PdfRecordParts({ textID: pdf.textID }),
        );
        return treeOf(entries);
      },
      (effect, attachmentKey) =>
        effect.pipe(
          Effect.catchTag("OutlineModelUnavailable", () => Effect.succeed([])),
          Effect.catch((error) =>
            Effect.logWarning("The outline of a PDF could not be made").pipe(
              Effect.annotateLogs({
                attachmentKey,
                problem: error.message,
                error,
              }),
              Effect.as([]),
            ),
          ),
        ),
    );

    const offerTo = (
      reader: PdfReader,
      attachmentKey: Effect.Effect<string | null>,
    ): Disposable => {
      const outlines = documentsOf(reader).pipe(
        Stream.switchMap((document) =>
          document === null
            ? Stream.empty
            : reading.changes.pipe(
                Stream.mapEffect(() => attachmentKey),
                Stream.filter((key) => key !== null),
                Stream.mapEffect((key) => outlineOf(key)),
                Stream.filter((outline) => outline.length > 0),
                Stream.changes,
                Stream.map((outline) => ({ document, outline })),
              ),
        ),
      );
      const stop = bridge.subscribe(outlines, ({ document, outline }) => {
        if (document.current()) reader.offerOutline(outline);
      });
      return {
        [Symbol.dispose]: () => {
          stop();
          reader.offerOutline(null);
        },
      };
    };

    const extension: ReaderExtension = {
      id: "zotlit-generated-outline",
      kinds: ["view"],
      attach: ({ reader, host }) =>
        offerTo(
          reader,
          files
            .resolveFile(host.file, { wait: INDEX_WAIT })
            .pipe(
              Effect.map((found) =>
                found.kind === "resolved" ? found.attachmentKey : null,
              ),
            ),
        ),
      attachSource: ({ reader, host }) =>
        host.source.owner === ATTACHMENT_SOURCE_OWNER
          ? offerTo(reader, Effect.succeed(host.source.key))
          : undefined,
    };
    yield* whileConnected(connection, connections, (api) =>
      Effect.acquireRelease(
        Effect.sync(() => api.addExtension(extension)),
        (remove) => Effect.sync(remove),
      ),
    );
  }).pipe(withLogCategory("pdf-outline")),
);
