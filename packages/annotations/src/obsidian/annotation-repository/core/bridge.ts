import {
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Request,
  RequestResolver,
} from "effect";

import { libraryPath } from "@zotlit/plugin-services/core/zotero-local-api/wire.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { DatabaseAnswer } from "./model.ts";

type DatabaseRowsError =
  | Effect.Error<ZoteroReads["Service"]["snapshot"]>
  | Effect.Error<
      ReturnType<ZoteroReads["Service"]["reads"]["AnnotationsOfAttachments"]>
    >;

class DatabaseRows extends Request.Class<
  { readonly attachmentKey: string; readonly generation: number },
  DatabaseAnswer,
  DatabaseRowsError
> {}

function databaseRowsResolver(
  db: Pick<ZoteroReads["Service"], "snapshot">,
  fibers: FiberSet.FiberSet,
  source: "file" | "web-api",
): RequestResolver.RequestResolver<DatabaseRows> {
  return RequestResolver.makeGrouped<DatabaseRows, number>({
    key: ({ request }) => request.generation,
    resolver: (entries) =>
      Effect.gen(function* () {
        const attachmentKeys = [
          ...new Set(entries.map(({ request }) => request.attachmentKey)),
        ];
        const reads = yield* db.snapshot;
        const [found, libraries, database, readOnly] = yield* Effect.all(
          [
            reads.AnnotationsOfAttachments({ attachmentKeys }),
            reads.Libraries({}),
            reads.DatabaseIdentity({}),
            source === "file"
              ? reads.LocalReadOnlyLibraries({})
              : Effect.succeed([]),
          ],
          { concurrency: "unbounded" },
        );
        yield* Effect.logDebug(
          "Annotations batch read from the Zotero database",
        ).pipe(Effect.annotateLogs({ attachments: attachmentKeys.length }));
        const localReadOnly = new Set(readOnly.map(libraryPath));
        const byKey = new Map(found.map((rows) => [rows.attachmentKey, rows]));
        for (const entry of entries) {
          const rows = byKey.get(entry.request.attachmentKey);
          if (rows)
            entry.completeUnsafe(
              Exit.succeed({ found: rows, libraries, database, localReadOnly }),
            );
        }
      }).pipe(
        Effect.scoped,
        (batch) => FiberSet.run(fibers, batch),
        Effect.flatMap((fiber) => Fiber.join(fiber)),
      ),
  });
}

function databaseRows(
  core: {
    readonly databaseGeneration: number;
    readonly databaseRows: RequestResolver.RequestResolver<DatabaseRows>;
  },
  attachmentKey: string,
): Effect.Effect<DatabaseAnswer, DatabaseRowsError> {
  return Effect.request(
    new DatabaseRows({ attachmentKey, generation: core.databaseGeneration }),
    core.databaseRows,
  );
}

export { databaseRowsResolver, databaseRows };
export type { DatabaseRowsError };
