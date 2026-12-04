import { Array as Arr, Effect, Stream } from "effect";
import type { RpcClientError } from "effect/rpc";

import type { CiteRef } from "@zotlit/db";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import type {
  DbUnavailable,
  ReadTooLarge,
  SnapshotExpired,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import type { TemplateDataError, TemplateDataServices } from "./data.ts";
import { readTemplateData } from "./data.ts";

export interface MigrationVerificationData {
  readonly note: object;
  readonly filename: object;
  readonly annotation: object | null;
  readonly citation: readonly CiteRef[];
}

export type MigrationVerificationError =
  | TemplateDataError
  | DbUnavailable
  | ReadTooLarge
  | SnapshotExpired
  | RpcClientError.RpcClientError;

interface Verified {
  readonly base: MigrationVerificationData;
  readonly complete: MigrationVerificationData | null;
}

const load = (indexedKey: string, root: "note" | "filename" | "annotation") =>
  readTemplateData(indexedKey, root);

export const readMigrationVerificationData = Effect.fn(
  "TemplateMigration.readVerificationData",
)(function* (options: {
  annotation: boolean;
}): Effect.fn.Return<
  MigrationVerificationData | null,
  MigrationVerificationError,
  TemplateDataServices | LibraryScope
> {
  const libraryScope = yield* LibraryScope;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const reads = yield* (yield* ZoteroReads).snapshot;
      const libraries = yield* reads.Libraries({});
      const scope = yield* libraryScope.resolveLibraries(libraries);
      const candidates = Stream.fromIterable(scope.available, {
        chunkSize: 1,
      }).pipe(
        Stream.flatMap((library) =>
          Stream.unwrap(
            Effect.map(
              reads.ScopeItemIDs({
                kind: "literature-items",
                libraryID: library.libraryID,
              }),
              (itemIDs) => reads.DisplayRefs({ itemIDs: itemIDs ?? [] }),
            ),
          ),
        ),
        Stream.flatMap((slice) =>
          Stream.fromIterable(
            slice.flatMap(({ ref }) => (ref ? [ref.indexedKey] : [])),
            { chunkSize: 1 },
          ),
        ),
      );

      const verified = yield* candidates.pipe(
        Stream.mapEffect(
          Effect.fnUntraced(function* (indexedKey) {
            const citation = yield* citationVerificationRefs(reads, indexedKey);
            const [note, filename] = yield* Effect.all(
              [load(indexedKey, "note"), load(indexedKey, "filename")],
              { concurrency: "unbounded" },
            );
            if (note.kind !== "data" || filename.kind !== "data") return null;
            const base: MigrationVerificationData = {
              note: note.data,
              filename: filename.data,
              annotation: null,
              citation,
            };
            if (!options.annotation) return { base, complete: base };
            const annotationKey = firstAnnotationIndexedKey(note.data);
            if (!annotationKey) return { base, complete: null };
            const annotation = yield* load(annotationKey, "annotation");
            return {
              base,
              complete:
                annotation.kind === "data"
                  ? { ...base, annotation: annotation.data }
                  : null,
            };
          }),
        ),
        Stream.filter((candidate) => candidate !== null),
        Stream.takeUntil((candidate) => candidate.complete !== null),
        Stream.runFold(
          (): Verified | null => null,
          (first, candidate): Verified => ({
            base: (first ?? candidate).base,
            complete: candidate.complete,
          }),
        ),
      );
      return verified && (verified.complete ?? verified.base);
    }),
  );
});

const citationVerificationRefs = Effect.fnUntraced(function* (
  reads: ZoteroReadsApi,
  indexedKey: string,
) {
  const items = yield* reads.ItemsByIndexedKeys({ indexedKeys: [indexedKey] });
  const item = items.get(indexedKey);
  if (!item) return [] as readonly CiteRef[];
  const citationKey =
    "citationKey" in item.fields ? (item.fields.citationKey ?? null) : null;
  return [{ citationKey, item }] as readonly CiteRef[];
});

function firstAnnotationIndexedKey(data: object): string | undefined {
  if (!("annotations" in data) || !Arr.isArray(data.annotations)) {
    return undefined;
  }
  for (const annotation of data.annotations) {
    if (
      annotation !== null &&
      typeof annotation === "object" &&
      "indexedKey" in annotation &&
      typeof annotation.indexedKey === "string"
    ) {
      return annotation.indexedKey;
    }
  }
  return undefined;
}
