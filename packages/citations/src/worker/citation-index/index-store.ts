import type { ParseError } from "#worker/citation-parse/rpc.ts";
import { Effect, Semaphore } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";

import type { CitationShifts } from "./citation-anchors.ts";
import {
  anchorDigest,
  citationAnchors,
  recordAnchorDigest,
  citationDigest,
  NO_CITATIONS,
  shiftRuns,
} from "./citation-anchors.ts";
import type { IndexedKeys, KeyChange } from "./index-keys.ts";
import { indexedKeys, KEY_KINDS, keyChange, keyDigest } from "./index-keys.ts";
import type { NoteScanRecord } from "./scan-note.ts";
import type {
  AnchoredRecord,
  CitationDocumentRecord,
  CitekeyStore,
  StoredRecord,
} from "./store.ts";
import { SCANNER_REVISION } from "./store.ts";

import { CitationStoreFailed } from "#worker/citation-parse/rpc.ts";

export interface IndexRequest {
  readonly path: string;
  readonly generation: number;
  readonly text: string;
  readonly mtime: number;
  readonly size: number;
  readonly fullKeys?: true;
}

export interface IndexAnswer {
  readonly path: string;
  readonly generation: number;
  readonly mtime: number;
  readonly size: number;
  readonly scannerRevision: number;
  readonly changed: boolean;
  readonly citationsChanged: boolean;
  readonly shifts?: CitationShifts;
  readonly empty: boolean;
  readonly citekeys: KeyChange;
  readonly wikilinks: KeyChange;
  readonly annotations: KeyChange;
  readonly annotationCitations: KeyChange;
  readonly digest: string;
  readonly keys?: IndexedKeys;
  readonly persisted: boolean;
  readonly error?: string;
}

export interface RestoredPath extends IndexedKeys {
  readonly path: string;
  readonly mtime: number;
  readonly size: number;
  readonly scannerRevision: number;
  readonly empty: boolean;
}

export type ScannedFields = Pick<
  NoteScanRecord,
  | "citekeys"
  | "wikilinks"
  | "malformedWikilinks"
  | "annotations"
  | "malformedAnnotationCitations"
  | "citations"
  | "escapes"
>;

export function scanContentEqual(
  previous: ScannedFields | undefined,
  next: ScannedFields,
): boolean {
  return (
    occurrencesEqual(previous?.citekeys ?? [], next.citekeys) &&
    occurrencesEqual(previous?.wikilinks ?? [], next.wikilinks) &&
    occurrencesEqual(
      (previous?.malformedWikilinks ?? []).map(({ occurrence }) => occurrence),
      next.malformedWikilinks.map(({ occurrence }) => occurrence),
    ) &&
    JSON.stringify(previous?.annotations ?? []) ===
      JSON.stringify(next.annotations) &&
    JSON.stringify(previous?.malformedAnnotationCitations ?? []) ===
      JSON.stringify(next.malformedAnnotationCitations)
  );
}

function occurrencesEqual(
  previous: ScannedFields["citekeys"],
  next: ScannedFields["citekeys"],
): boolean {
  if (previous.length !== next.length) return false;
  return previous.every((occurrence, index) => {
    const other = next[index]!;
    return (
      occurrence.kind === other.kind &&
      occurrence.raw === other.raw &&
      occurrence.fragment === other.fragment &&
      occurrence.position.start.offset === other.position.start.offset &&
      occurrence.position.end.offset === other.position.end.offset
    );
  });
}

const EXCLUSIVE = 2 ** 30;

export const makeIndexStore = Effect.fnUntraced(function* (
  openStore: () => Promise<CitekeyStore>,
  scan: (request: IndexRequest) => Effect.Effect<ScannedFields, ParseError>,
  deleteStore: () => Promise<void>,
) {
  const store = yield* Semaphore.make(EXCLUSIVE);
  const shared = store.withPermits(1);
  const exclusive = store.withPermits(EXCLUSIVE);
  const paths = new Map<string, Semaphore.Semaphore>();
  const pathLock = (path: string) => {
    let lock = paths.get(path);
    if (!lock) {
      lock = Semaphore.makeUnsafe(1);
      paths.set(path, lock);
    }
    return lock.withPermits(1);
  };
  let opened: Promise<CitekeyStore> | undefined;
  const open = () =>
    (opened ??= openStore().catch((error: unknown) => {
      opened = undefined;
      throw error;
    }));
  const failed = (cause: unknown) =>
    CitationStoreFailed.make({ message: String(cause) });
  let warned = false;
  const warnRebuilt = (store: CitekeyStore) => {
    if (!store.rebuilt || warned) return Effect.void;
    warned = true;
    return Effect.logWarning(
      "Rebuilt the citation index store that a newer ZotLit version wrote",
    ).pipe(withLogCategory("citation-index"));
  };
  const call = <A>(run: (store: CitekeyStore) => Promise<A>) =>
    Effect.tryPromise({ try: open, catch: failed }).pipe(
      Effect.tap(warnRebuilt),
      Effect.flatMap((store) =>
        Effect.tryPromise({ try: () => run(store), catch: failed }),
      ),
    );
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      const store = await opened?.catch(() => undefined);
      store?.close();
    }),
  );

  const index = (request: IndexRequest) =>
    pathLock(request.path)(
      Effect.gen(function* () {
        const scanned = yield* scan(request);
        return yield* shared(commit(request, scanned));
      }),
    );

  const commit = (request: IndexRequest, scanned: ScannedFields) =>
    Effect.gen(function* () {
      const next: StoredRecord = {
        path: request.path,
        mtime: request.mtime,
        size: request.size,
        scannerRevision: SCANNER_REVISION,
        citekeys: scanned.citekeys,
        wikilinks: scanned.wikilinks,
        malformedWikilinks: scanned.malformedWikilinks,
        annotations: scanned.annotations,
        malformedAnnotationCitations: scanned.malformedAnnotationCitations,
        citations: scanned.citations,
        escapes: scanned.escapes,
        citationDigest: citationDigest(request.text, scanned),
      };
      const read = yield* Effect.result(
        call((store) => store.get(request.path)),
      );
      const previous = read._tag === "Success" ? read.success : undefined;
      const citationsChanged =
        (previous?.citationDigest ?? NO_CITATIONS) !== next.citationDigest;
      const same = scanContentEqual(previous, next) && !citationsChanged;
      const before = previous && citationAnchors(previous);
      const after = citationAnchors(next);
      const shifts: CitationShifts | undefined =
        same || citationsChanged || !before
          ? undefined
          : {
              from: anchorDigest(before),
              to: anchorDigest(after),
              runs: shiftRuns(before, after),
            };
      const unchanged =
        same &&
        previous?.mtime === next.mtime &&
        previous.size === next.size &&
        previous.scannerRevision === SCANNER_REVISION;
      const written = unchanged
        ? undefined
        : yield* Effect.result(call((store) => store.put(next)));
      const keysBefore = indexedKeys(previous);
      const keysAfter = indexedKeys(next);
      const failure =
        read._tag === "Failure"
          ? read.failure
          : written?._tag === "Failure"
            ? written.failure
            : undefined;
      const changes = Object.fromEntries(
        KEY_KINDS.map((kind) => [
          kind,
          keyChange(keysBefore[kind], keysAfter[kind]),
        ]),
      ) as Record<keyof IndexedKeys, KeyChange>;
      return {
        path: request.path,
        generation: request.generation,
        mtime: request.mtime,
        size: request.size,
        scannerRevision: SCANNER_REVISION,
        changed: !same,
        citationsChanged,
        ...(shifts ? { shifts } : {}),
        empty: scanContentEqual(undefined, next),
        ...changes,
        digest: keyDigest(keysAfter),
        ...(request.fullKeys ? { keys: keysAfter } : {}),
        persisted: failure === undefined,
        ...(failure ? { error: failure.message } : {}),
      } satisfies IndexAnswer;
    });

  return {
    index,
    restore: exclusive(
      Effect.map(
        call((store) => store.load()),
        (records): RestoredPath[] =>
          records.map(({ path, mtime, size, scannerRevision, ...record }) => ({
            path,
            mtime,
            size,
            scannerRevision,
            empty: scanContentEqual(undefined, record),
            ...indexedKeys(record),
          })),
      ),
    ),
    records: (paths: readonly string[]) =>
      shared(
        Effect.map(
          call((store) => store.getMany(paths)),
          (records): AnchoredRecord[] =>
            records.map(
              ({
                citations: _citations,
                escapes: _escapes,
                citationDigest: _digest,
                ...record
              }) => ({
                ...record,
                anchors: recordAnchorDigest({
                  ...record,
                  citations: _citations,
                }),
              }),
            ),
        ),
      ),
    document: (path: string) =>
      shared(
        Effect.map(
          call((store) => store.get(path)),
          (record): CitationDocumentRecord | null => {
            if (!record) return null;
            const { citationDigest: _digest, ...document } = record;
            return {
              ...document,
              anchors: recordAnchorDigest(record),
            };
          },
        ),
      ),
    move: (oldPath: string, path: string) =>
      pathLock(oldPath)(
        pathLock(path)(
          shared(
            call(async (store) => {
              const record = await store.get(oldPath);
              if (!record) return;
              await store.drop(oldPath);
              await store.put({ ...record, path });
            }),
          ),
        ),
      ),
    drop: (path: string) =>
      pathLock(path)(shared(call((store) => store.drop(path)))),
    clear: exclusive(
      Effect.tryPromise({ try: open, catch: failed }).pipe(
        Effect.matchEffect({
          onSuccess: (store) =>
            Effect.tryPromise({ try: () => store.clear(), catch: failed }),
          onFailure: () =>
            Effect.logWarning(
              "Deleting the citation index store that could not open",
            ).pipe(
              withLogCategory("citation-index"),
              Effect.andThen(
                Effect.tryPromise({ try: deleteStore, catch: failed }),
              ),
            ),
        }),
      ),
    ),
  };
});

export type IndexStore = Effect.Success<ReturnType<typeof makeIndexStore>>;
