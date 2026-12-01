import type { ParseError } from "#worker/citation-parse/rpc.ts";
import { Effect, Semaphore } from "effect";

import type { IndexedKeys, KeyChange } from "./index-keys.ts";
import { indexedKeys, KEY_KINDS, keyChange, keyDigest } from "./index-keys.ts";
import type { NoteScanRecord } from "./scan-note.ts";
import type { CitekeyRecord, CitekeyStore } from "./store.ts";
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
  const call = <A>(run: (store: CitekeyStore) => Promise<A>) =>
    Effect.tryPromise({
      try: async () => {
        opened ??= openStore();
        return run(await opened);
      },
      catch: (cause) => CitationStoreFailed.make({ message: String(cause) }),
    });
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      const store = await opened?.catch(() => undefined);
      store?.[Symbol.dispose]();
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
      const next: CitekeyRecord = {
        path: request.path,
        mtime: request.mtime,
        size: request.size,
        scannerRevision: SCANNER_REVISION,
        citekeys: scanned.citekeys,
        wikilinks: scanned.wikilinks,
        malformedWikilinks: scanned.malformedWikilinks,
        annotations: scanned.annotations,
        malformedAnnotationCitations: scanned.malformedAnnotationCitations,
      };
      const read = yield* Effect.result(
        call((store) => store.get(request.path)),
      );
      const previous = read._tag === "Success" ? read.success : undefined;
      const same = scanContentEqual(previous, next);
      const unchanged =
        same &&
        previous?.mtime === next.mtime &&
        previous.size === next.size &&
        previous.scannerRevision === SCANNER_REVISION;
      const written = unchanged
        ? undefined
        : yield* Effect.result(call((store) => store.put(next)));
      const before = indexedKeys(previous);
      const after = indexedKeys(next);
      const failure =
        read._tag === "Failure"
          ? read.failure
          : written?._tag === "Failure"
            ? written.failure
            : undefined;
      const changes = Object.fromEntries(
        KEY_KINDS.map((kind) => [kind, keyChange(before[kind], after[kind])]),
      ) as Record<keyof IndexedKeys, KeyChange>;
      return {
        path: request.path,
        generation: request.generation,
        mtime: request.mtime,
        size: request.size,
        scannerRevision: SCANNER_REVISION,
        changed: !same,
        empty: scanContentEqual(undefined, next),
        ...changes,
        digest: keyDigest(after),
        ...(request.fullKeys ? { keys: after } : {}),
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
      shared(call((store) => store.getMany(paths))),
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
    clear: exclusive(call((store) => store.clear())),
  };
});

export type IndexStore = Effect.Success<ReturnType<typeof makeIndexStore>>;
