import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PubSub,
  Queue,
  Schema,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import type { TAbstractFile } from "obsidian";
import { TFile } from "obsidian";

import { obsidianEvents } from "@zotlit/obsidian-kit/effect-obsidian-events.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type { MetadataEvent } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { VaultEvent } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import type { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { sameStatus } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry-state.ts";
import {
  NoteIndex,
  resolveLiteratureNoteIn,
} from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  CitationLookupAnswer,
  CitationLookupRequest,
} from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import { heldResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import type { CitationLookupStatus } from "./lookup-service.ts";
import { CitationLookup, lookupAnswerKey } from "./lookup-service.ts";

import { ParseWorkerUnavailable } from "#core/citation-parse/client.ts";
import { CitationParse } from "#obsidian/citation-parse/service.ts";
export type { CitationLookupObservation } from "./lookup-service.ts";

const OCCURRENCES_PER_TURN = 2000;

import type { ParseError } from "#core/citation-parse/client.ts";
import type {
  CitationShifts,
  ShiftRun,
} from "#worker/citation-index/citation-anchors.ts";
import type {
  IndexedKeys,
  KeyKind,
} from "#worker/citation-index/index-keys.ts";
import type { IndexAnswer } from "#worker/citation-index/index-store.ts";
import type { AnnotationOccurrence } from "#worker/citation-index/scan-note.ts";
import type {
  AnchoredRecord,
  CitationDocumentRecord,
} from "#worker/citation-index/store.ts";

import type { CitekeyResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import { describeJoinedCandidates } from "./ambiguity.ts";
import type { CitationOutcome } from "./outcome.ts";
import { citationOutcome } from "./outcome.ts";
import { annotationCitations, readParsedNote } from "./parsed-note.ts";
import type { Citation, ResolvedNote } from "./query.ts";
import { groupCitations } from "./query.ts";
import type { CitationOccurrence, CitationSyntax } from "./scan.ts";
import { occurrencesEqual } from "./scan.ts";
import type { ReferenceSourceJoin } from "./sources.ts";
import { readReferenceSources } from "./sources.ts";

import {
  beginMeasuredScan,
  observedScan,
  observeScanTimings,
  scanMeasurementClock,
} from "#core/citation-parse/scan-timings.ts";
import {
  recordAnchorDigest,
  shiftedPosition,
} from "#worker/citation-index/citation-anchors.ts";
import { KEY_KINDS, KeyDigest } from "#worker/citation-index/index-keys.ts";
import { SCANNER_REVISION } from "#worker/citation-index/store.ts";

export {
  citationsEqual,
  type Citation,
  type ResolvedNote,
  type ResolveOccurrence,
} from "./query.ts";
export {
  type CitationOccurrence,
  type CitationSyntax,
  type MalformedWikilinkCitation,
} from "./scan.ts";
export {
  readReferenceSources,
  toZoteroOpenableAttachments,
  type DatabaseReadability,
  type ReferenceSource,
  type ReferenceSourceJoin,
} from "./sources.ts";
export {
  type CitekeyRecord,
  type CitekeyStore,
  type FileScan,
} from "#worker/citation-index/store.ts";
export type { AnnotationOccurrence } from "#worker/citation-index/scan-note.ts";

type CitationRecord = Pick<
  AnchoredRecord,
  | "citekeys"
  | "wikilinks"
  | "malformedWikilinks"
  | "annotations"
  | "malformedAnnotationCitations"
>;

export interface AnnotationUse {
  readonly path: string;
  readonly occurrence: AnnotationOccurrence;
}

export type CitationKeyRef = Pick<CitationOccurrence, "kind" | "raw">;

interface IndexEntry {
  path: string;
  mtime: number;
  size: number;
  scannerRevision: number;
  empty: boolean;
  readonly keys: { readonly [kind in KeyKind]: Set<string> };
  readonly digest: KeyDigest;
}

export interface CitedByGroup {
  readonly path: string;
  readonly occurrences: readonly CitationOccurrence[];
}

export type CitationCoverage = "indexing" | "complete" | "degraded";
export type CitationKeyResolution = Exclude<
  CitationLookupStatus,
  "pending"
> | null;

export type CitationSyntaxAdmission = "included" | "excluded";

export type CitationSyntaxes = Readonly<
  Record<CitationSyntax, CitationSyntaxAdmission>
>;

export type CitationSettleOutcome = "settled" | "timeout";

export interface FollowedDocument {
  readonly set: DocumentCitationSet;
  readonly shifts: readonly (readonly ShiftRun[])[];
}

export interface CitedBySnapshot {
  groups: readonly CitedByGroup[];
  coverage: CitationCoverage;
  resolution: CitationKeyResolution;
  pack: PackBinaryRefusal | null;
}

type ScanFailure = "note" | "no-worker";

const scanFailureOf = (error: VaultError | ParseError): ScanFailure =>
  Schema.is(ParseWorkerUnavailable)(error) ? "no-worker" : "note";

const sameRefusal = (
  a: PackBinaryRefusal | null,
  b: PackBinaryRefusal | null,
): boolean => (a && b ? sameStatus(a, b) : a === b);

export function citedBySnapshotsEqual(
  prev: CitedBySnapshot,
  next: CitedBySnapshot,
): boolean {
  if (
    prev.coverage !== next.coverage ||
    prev.resolution !== next.resolution ||
    !sameRefusal(prev.pack, next.pack) ||
    prev.groups.length !== next.groups.length
  ) {
    return false;
  }
  return prev.groups.every((group, index) => {
    const other = next.groups[index]!;
    return (
      group.path === other.path &&
      occurrencesEqual(group.occurrences, other.occurrences)
    );
  });
}

export interface DocumentCitationSet extends ReferenceSourceJoin {
  syntaxes: CitationSyntaxes;
  omittedSyntaxes: CitationSyntax[];
  coverage: CitationCoverage;
  occurrences: CitationOccurrence[];
  citations: Citation[];
  errors: DocumentCitationError[];
  lookup: CitationLookupAnswer;
}

export interface DocumentCitationError {
  outcome?: CitationOutcome;
  kind: "malformed-wikilink" | "malformed-annotation";
  occurrence: CitationOccurrence;
}

export function documentCitationErrorsEqual(
  prev: readonly DocumentCitationError[],
  next: readonly DocumentCitationError[],
): boolean {
  if (prev.length !== next.length) return false;
  return prev.every((error, index) => {
    const other = next[index]!;
    return (
      error.kind === other.kind &&
      occurrencesEqual([error.occurrence], [other.occurrence])
    );
  });
}

const BACKFILL_CONCURRENCY = 4;

const NO_KEYS: IndexedKeys = {
  citekeys: [],
  wikilinks: [],
  annotations: [],
  annotationCitations: [],
};

class CitedByObserverError extends Schema.TaggedError<
  CitedByObserverError,
  { readonly brand: unique symbol }
>()("CitedByObserverError", { cause: Schema.Defect() }) {}

export interface CitationIndexState {
  readonly backfilled: boolean;
  readonly backfillFailed: boolean;
  readonly coverage: CitationCoverage;
  readonly stopped: boolean;
  readonly syntaxes: CitationSyntaxes;
}
export type CitationIndexEvent =
  | {
      readonly type: "changed";
      readonly path: string;
      readonly shifts?: CitationShifts;
    }
  | { readonly type: "membership-changed" | "cited-by-invalidated" };

export class CitationIndex extends Context.Service<
  CitationIndex,
  Effect.Success<ReturnType<typeof makeCitationIndex>>
>()("zotlit/citation-index/CitationIndex") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    CitationIndex: CitationIndex;
  }
}

export const layerCitationIndex = Layer.effect(
  CitationIndex,
  makeCitationIndex(),
);

function makeCitationIndex() {
  return Effect.gen(function* () {
    const { appId } = yield* ObsidianEnv;
    const metadata = yield* MetadataCache;
    const workspace = yield* Workspace;
    const vault = yield* Vault;
    const db = yield* ZoteroReads;
    const libraryScope = yield* LibraryScope;
    const noteIndex = yield* NoteIndex;
    const settings = yield* PluginSettings;
    const lookupService = yield* CitationLookup;
    const parser = yield* CitationParse;
    const scopeResult = yield* Scope.Scope;
    const scope = yield* Scope.fork(scopeResult);
    const bridge = yield* scopedBridge;
    const indexedKeyOf = Effect.fnUntraced(function* (
      linkpath: string,
      sourcePath: string,
    ) {
      return (
        (yield* resolveLiteratureNoteIn(metadata, linkpath, sourcePath))
          ?.indexedKey ?? null
      );
    });
    const recover = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError("Citation index operation failed", cause),
        ),
        withLogCategory("citation-index"),
      );
    const log = (
      level: "debug" | "warn" | "error",
      message: string,
      fields: Record<string, unknown>,
    ) => {
      const write =
        level === "debug"
          ? Effect.logDebug
          : level === "warn"
            ? Effect.logWarning
            : Effect.logError;
      return write(message).pipe(
        Effect.annotateLogs(fields),
        withLogCategory("citation-index"),
      );
    };
    const joinSources = (
      citations: Parameters<typeof readReferenceSources>[1],
    ) => readReferenceSources(db, citations);
    const entries = new Map<string, IndexEntry>();
    const pathsByKey: { readonly [kind in KeyKind]: Map<string, Set<string>> } =
      {
        citekeys: new Map(),
        wikilinks: new Map(),
        annotations: new Map(),
        annotationCitations: new Map(),
      };
    const failedPaths = new Map<string, ScanFailure>();
    const generations = new Map<string, number>();
    const droppedAt = new Map<string, number>();
    const adoptedAt = new Map<string, number>();
    interface PendingScan {
      path: string;
      readonly generation: number;
      readonly detached: Deferred.Deferred<void>;
      readonly fiber: Fiber.Fiber<IndexEntry | null, ParseError>;
    }
    const pendingScans = new Map<string, PendingScan>();
    const joinPending = (pending: PendingScan) =>
      Effect.raceFirst(
        Fiber.join(pending.fiber),
        Effect.as(Deferred.await(pending.detached), null),
      );
    let nextGeneration = 0;
    let activeBuildNumber = 0;
    let resetting: Deferred.Deferred<void> | null = null;
    const storeOps = new Set<Fiber.Fiber<void>>();
    const restored = yield* Deferred.make<void>();
    const initial = yield* settings.current;
    let includePandocCitations = initial["citation.pandoc-citations"];
    let includeWikilinkCitations = initial["citation.wikilink-citations"];
    let includeAnnotationCitations = initial["citation.annotation-citations"];
    let backfilled = false;
    let backfillBuild = -1;
    let backfillFailed = false;
    let stopped = false;
    const state = yield* SubscriptionRef.make<CitationIndexState>({
      backfilled,
      backfillFailed,
      stopped,
      coverage: "indexing",
      syntaxes: syntaxes(),
    });
    const current = SubscriptionRef.get(state);
    const changes = SubscriptionRef.changes(state).pipe(
      Stream.takeUntil((value) => value.stopped),
    );
    const packRefusal = Effect.gen(function* () {
      const worker = yield* parser.state;
      return worker.state === "waiting-for-pack"
        ? worker.reason
        : ((yield* db.current).error?.pack ?? null);
    });
    const bus = yield* PubSub.unbounded<CitationIndexEvent>();
    yield* Effect.addFinalizer(() => PubSub.shutdown(bus));
    const events = Stream.fromPubSub(bus);
    function publishState() {
      return SubscriptionRef.set(state, {
        backfilled,
        backfillFailed,
        stopped,
        coverage: getCoverage(),
        syntaxes: syntaxes(),
      });
    }
    const emit = Effect.fnUntraced(function* (
      type: CitationIndexEvent["type"] | "backfilled",
      path?: string,
      shifts?: CitationShifts,
    ) {
      if (type !== "changed") yield* publishState();
      if (type === "backfilled") return;
      PubSub.publishUnsafe(
        bus,
        type === "changed"
          ? { type, path: path!, ...(shifts ? { shifts } : {}) }
          : { type },
      );
    });
    const recordsOf = Effect.fnUntraced(function* (
      paths: readonly string[],
    ): Effect.fn.Return<
      ReadonlyMap<string, Omit<AnchoredRecord, "path">>,
      ParseError
    > {
      if (paths.length === 0) return new Map();
      yield* Fiber.awaitAll([...storeOps]);
      const records = yield* parser.records(appId, paths);
      return new Map(records.map(({ path, ...scan }) => [path, scan] as const));
    });

    const storedScan = Effect.fnUntraced(function* (file: TFile) {
      const entry = yield* coverFile(file);
      if (!entry) return null;
      yield* Fiber.awaitAll([...storeOps]);
      return yield* parser.document(appId, file.path);
    });

    const getFileScan = Effect.fn("CitationIndex.getFileScan")(function* (
      file: TFile,
    ) {
      const entry = yield* coverFile(file);
      if (
        !entry ||
        entry.mtime !== file.stat.mtime ||
        entry.size !== file.stat.size
      )
        return null;
      return (yield* recordsOf([file.path])).get(file.path) ?? null;
    });

    const readDocument = Effect.fnUntraced(function* (
      file: TFile,
      include?: CitationLookupRequest,
    ) {
      const scan = yield* storedScan(file);
      const set = yield* composeDocument(file, scan, {
        include,
        syntaxes: syntaxes(),
        coverage: getCoverage(),
      });
      return { set, anchors: scan?.anchors ?? null };
    });

    const getDocumentCitationSet = Effect.fn(
      "CitationIndex.getDocumentCitationSet",
    )(function* (
      file: TFile,
      {
        include,
      }: {
        include?: CitationLookupRequest;
      } = {},
    ) {
      return (yield* readDocument(file, include)).set;
    });

    const followDocument = (file: TFile) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const changes = yield* PubSub.subscribe(bus);
          let anchors: string | null = null;
          let followed: FollowedDocument | null = null;
          const read = Effect.map(readDocument(file), (document) => {
            anchors = document.anchors;
            followed = { set: document.set, shifts: [] };
            return followed;
          });
          const cites = (items: readonly string[]) => {
            if (!followed || followed.set.database !== "ready") return true;
            const { citations, sources } = followed.set;
            const cited = new Set(
              citations.map(({ indexedKey }) => indexedKey),
            );
            return items.some((key) => cited.has(key) || sources.has(key));
          };
          const next = (
            event: CitationIndexEvent | "read",
          ): Effect.Effect<
            FollowedDocument | null,
            Effect.Error<typeof read>
          > => {
            if (event === "read" || event.type !== "changed") return read;
            if (event.path !== file.path) return Effect.succeed(null);
            const { shifts } = event;
            if (shifts?.to === anchors) return Effect.succeed(null);
            if (!shifts || shifts.from !== anchors || !followed) return read;
            anchors = shifts.to;
            followed = {
              set: followed.set,
              shifts: [...followed.shifts, shifts.runs],
            };
            return Effect.succeed(followed);
          };
          return Stream.mergeAll(
            [
              Stream.make<[CitationIndexEvent | "read"]>("read"),
              Stream.fromSubscription(changes),
              noteIndex.changes.pipe(
                Stream.filter(
                  (change) =>
                    change.type === "changed" || change.type === "indexed",
                ),
                Stream.map(() => "read" as const),
              ),
              filterTag(db.events, "changed").pipe(
                Stream.filter(({ items }) => !items || cites(items)),
                Stream.map(() => "read" as const),
              ),
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Stream.mapEffect((event) => next(event)),
            Stream.filter((value) => value !== null),
          );
        }),
      );

    const composeDocument = Effect.fn("CitationIndex.composeDocument")(
      function* (
        file: TFile,
        scan: CitationRecord | null,
        {
          include,
          syntaxes,
          coverage,
        }: {
          include?: CitationLookupRequest;
          syntaxes: CitationSyntaxes;
          coverage: CitationCoverage;
        },
      ): Effect.fn.Return<
        DocumentCitationSet,
        Effect.Error<ReturnType<typeof lookupService.read>>
      > {
        const { citekeys, wikilinks, annotations, malformedAnnotations } =
          admitted(scan, syntaxes);
        const omittedSyntaxes = yield* omittedDocument(
          scan,
          file.path,
          syntaxes,
        );
        const local = new Map<CitationOccurrence, ResolvedNote | null>();
        const resolved = new Map<string, ResolvedNote | null>();
        const resolveEach = function* (
          occurrences: readonly CitationOccurrence[],
          lookup?: CitationLookupAnswer,
        ) {
          for (const [index, occurrence] of occurrences.entries()) {
            if (index % OCCURRENCES_PER_TURN === OCCURRENCES_PER_TURN - 1)
              yield* Effect.yieldNow;
            const key = `${occurrence.kind}\0${occurrence.raw}`;
            if (!resolved.has(key))
              resolved.set(key, yield* resolve(occurrence, file.path, lookup));
            local.set(occurrence, resolved.get(key)!);
          }
        };
        yield* resolveEach([
          ...wikilinks.occurrences,
          ...wikilinks.malformed.map(({ occurrence }) => occurrence),
        ]);
        const lookup = yield* lookupService.read({
          citekeys: [
            ...citekeys.map((occurrence) => occurrence.raw),
            ...(include?.citekeys ?? []),
          ],
          annotationKeys: [
            ...annotations.map((occurrence) => occurrence.raw),
            ...(include?.annotationKeys ?? []),
          ],
          indexedKeys: [
            ...wikilinks.occurrences.flatMap((occurrence) => {
              const key = local.get(occurrence)?.indexedKey;
              return key ? [key] : [];
            }),
            ...(include?.indexedKeys ?? []),
          ],
        });
        const ordered = [
          ...citekeys,
          ...wikilinks.occurrences,
          ...annotations,
        ].sort((a, b) => a.position.start.offset - b.position.start.offset);
        yield* resolveEach([...citekeys, ...annotations], lookup);
        const citations = groupCitations(
          ordered,
          (occurrence) => local.get(occurrence) ?? null,
        );
        const occurrences = citations
          .flatMap((citation) => citation.occurrences)
          .sort((a, b) => a.position.start.offset - b.position.start.offset);
        const errors: DocumentCitationError[] = wikilinks.malformed
          .filter(({ occurrence }) => local.get(occurrence) != null)
          .map(({ occurrence }) => ({
            kind: "malformed-wikilink" as const,
            occurrence,
          }));
        errors.push(
          ...malformedAnnotations.map(
            ({ destination, position }): DocumentCitationError => ({
              kind: "malformed-annotation",
              occurrence: { kind: "annotation", raw: destination, position },
            }),
          ),
        );
        errors.sort((a, b) => compareOccurrences(a.occurrence, b.occurrence));
        const candidates = [
          ...new Set([
            ...citekeys.map((occurrence) => occurrence.raw),
            ...(include?.citekeys ?? []),
          ]),
        ].flatMap((citekey) => {
          const resolved = lookup.resolve(citekey);
          return resolved.kind === "ambiguous" ? [...resolved.candidates] : [];
        });
        const libraries = new Map(
          ((yield* libraryScope.current)?.available ?? []).map((library) => [
            library.libraryID,
            library,
          ]),
        );
        const citedKeys = new Set(
          citations.map(({ indexedKey }) => indexedKey),
        );
        const joined = yield* joinSources([
          ...citations,
          ...candidates
            .filter(({ indexedKey }) => !citedKeys.has(indexedKey))
            .map(({ indexedKey }) => ({ indexedKey, linkpath: null })),
        ]);
        for (const citation of citations) {
          const first = citation.occurrences[0]!;
          const resolved =
            first.kind === "citekey" ? lookup.resolve(first.raw) : null;
          citation.outcome = citationOutcome(citation, {
            sources: joined.sources,
            presentKeys: joined.presentKeys,
            database: joined.database,
            resolution: resolved,
            candidates:
              resolved?.kind === "ambiguous"
                ? describeJoinedCandidates(
                    resolved.candidates,
                    joined.sources,
                    libraries,
                  )
                : [],
          });
        }
        for (const error of errors) error.outcome = { kind: "malformed" };
        return {
          occurrences,
          citations,
          errors,
          lookup,
          ...joined,
          syntaxes,
          omittedSyntaxes,
          coverage,
        };
      },
    );

    const parsedNote = (file: TFile) =>
      readParsedNote(file, (path) => generations.get(path) ?? 0).pipe(
        Effect.provideService(Vault, vault),
        Effect.provideService(CitationParse, parser),
      );

    const getCitationDocument = Effect.fn("CitationIndex.getCitationDocument")(
      function* (file: TFile) {
        const unchangedSince = (mtime: number, size: number) =>
          file.stat.mtime === mtime && file.stat.size === size;
        for (;;) {
          const { mtime, size } = file.stat;
          const entry = yield* coverFile(file);
          if (!unchangedSince(mtime, size)) continue;
          if (entry?.mtime === mtime && entry.size === size) {
            yield* Fiber.awaitAll([...storeOps]);
            const record = yield* parser.document(appId, file.path);
            const source = yield* vault.cachedRead(file);
            if (!unchangedSince(mtime, size)) continue;
            if (record?.mtime === mtime && record.size === size)
              return yield* citationDocument(file, source, record);
          }
          const { source, record } = yield* parsedNote(file);
          if (unchangedSince(mtime, size))
            return yield* citationDocument(file, source, {
              ...record,
              anchors: recordAnchorDigest(record),
            });
        }
      },
    );

    const citationDocument = Effect.fnUntraced(function* (
      file: TFile,
      source: string,
      record: CitationRecord &
        Pick<CitationDocumentRecord, "citations" | "anchors">,
    ) {
      const set = yield* composeDocument(file, record, {
        syntaxes: syntaxes(),
        coverage: getCoverage(),
      });
      return {
        source,
        citations: record.citations,
        anchors: record.anchors,
        set,
      };
    });

    const citedItems = Effect.fn("CitationIndex.citedItems")(function* (
      file: TFile,
    ): Effect.fn.Return<
      readonly string[],
      Effect.Error<ReturnType<typeof lookupService.citedItems>>
    > {
      const keys = admittedKeys(entries.get(file.path));
      const wikilinkKeys = new Set<string>();
      for (const linkpath of keys.wikilinks) {
        const indexedKey = yield* indexedKeyOf(linkpath, file.path);
        if (indexedKey) wikilinkKeys.add(indexedKey);
      }
      const items = yield* lookupService.citedItems({
        citekeys: [...keys.citekeys],
        annotationKeys: [...keys.annotationCitations],
      });
      return [...new Set([...items, ...wikilinkKeys])];
    });

    const whenIndexed = Stream.runHead(
      changes.pipe(Stream.filter((value) => value.backfilled || value.stopped)),
    ).pipe(Effect.asVoid, Effect.withSpan("CitationIndex.whenIndexed"));

    const observeCitedBy = Effect.fn("CitationIndex.observeCitedBy")(function* (
      indexedKey: string,
      callback: (snapshot: CitedBySnapshot) => void,
      {
        includeNote = () => true,
        onRound = () => {},
      }: {
        readonly includeNote?: (file: TFile) => boolean;
        readonly onRound?: () => void;
      } = {},
    ): Effect.fn.Return<() => void> {
      if (stopped) return () => {};
      const observationScope = yield* Scope.fork(scope);
      let disposed = false;
      let queued = false;
      let previous: CitedBySnapshot | null = null;
      const anchors = new Map<string, string>();
      const turn = Semaphore.makeUnsafe(1);
      const onChange = () => {
        if (disposed || queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          bridge.runAndForget(
            turn
              .withPermits(1)(publish())
              .pipe(recover, Effect.ensuring(Effect.sync(onRound))),
          );
        });
      };
      let answered: CitationLookupAnswer | undefined;
      const held = yield* Scope.provide(
        Effect.acquireDisposable(
          lookupService.observe(() => {
            if (held.current?.value === answered) return;
            answered = held.current?.value;
            onChange();
          }),
        ),
        observationScope,
      );
      const deliver = (next: CitedBySnapshot) =>
        Effect.try({
          try: () => callback(next),
          catch: (cause) => CitedByObserverError.make({ cause }),
        }).pipe(
          Effect.catch((error) =>
            log("warn", "Cited-by observer failed", { error }),
          ),
        );
      const publish = Effect.fnUntraced(function* () {
        if (disposed || stopped) return;
        held.set({
          citekeys: citationKeys(),
          annotationKeys: annotationCitationKeys(),
        });
        anchors.clear();
        const next = yield* citedBy(
          indexedKey,
          {
            resolve: (citekey) =>
              heldResolution(held.current?.value ?? null, citekey),
            parentOfAnnotation: (key) => {
              const answer = held.current?.value;
              return answer?.coversAnnotationKey(key)
                ? (answer.parentOfAnnotation(key)?.indexedKey ?? null)
                : null;
            },
          },
          {
            includeNote,
            byPath: yield* citationsByPath([
              "citekey",
              "wikilink",
              "annotation",
            ]),
            anchors,
          },
        );
        if (previous && citedBySnapshotsEqual(previous, next)) return;
        previous = next;
        yield* deliver(next);
      });
      const shift = (path: string, shifts: CitationShifts) =>
        turn.withPermits(1)(
          Effect.gen(function* () {
            if (disposed || stopped || !previous) return;
            const group = previous.groups.find((group) => group.path === path);
            if (!group || anchors.get(path) === shifts.to) return;
            const occurrences =
              anchors.get(path) === shifts.from
                ? group.occurrences.map((occurrence) => {
                    const position = shiftedPosition(
                      shifts.runs,
                      occurrence.position,
                    );
                    return position && { ...occurrence, position };
                  })
                : [undefined];
            if (occurrences.some((occurrence) => occurrence === undefined))
              return onChange();
            anchors.set(path, shifts.to);
            previous = {
              ...previous,
              groups: previous.groups.map((other) =>
                other === group
                  ? { path, occurrences: occurrences as CitationOccurrence[] }
                  : other,
              ),
            };
            yield* deliver(previous);
          }),
        );
      yield* Effect.all(
        [
          forkEach(events, (event) =>
            event.type === "changed" && event.shifts
              ? shift(event.path, event.shifts)
              : Effect.sync(onChange),
          ),
          forkEach(changes, () => Effect.sync(onChange)),
          forkEach(
            noteIndex.changes.pipe(
              Stream.filter(
                (change) =>
                  change.type === "changed" || change.type === "indexed",
              ),
            ),
            () => Effect.sync(onChange),
          ),
          forkEach(
            lookupService.changes.pipe(
              Stream.map((state) => lookupAnswerKey(state)),
              Stream.changes,
            ),
            () => Effect.sync(onChange),
          ),
        ],
        { concurrency: 1 },
      ).pipe(Scope.provide(observationScope));
      yield* Scope.provide(
        Effect.addFinalizer(() =>
          Effect.sync(() => {
            disposed = true;
          }),
        ),
        observationScope,
      );
      onChange();
      return () => {
        disposed = true;
        bridge.runAndForget(Scope.close(observationScope, Exit.void));
      };
    });

    const getCitedBy = Effect.fn("CitationIndex.getCitedBy")(function* (
      indexedKey: string,
      answer?: CitationLookupAnswer,
    ) {
      const occurrences = yield* citationsByPath([
        "citekey",
        "wikilink",
        "annotation",
      ]);
      const lookup =
        answer ??
        (yield* lookupService.read({
          annotationKeys: annotationCitationKeys(),
          citekeys: [...occurrences.values()].flatMap((citations) =>
            citations.flatMap((occurrence) =>
              occurrence.kind === "citekey" ? [occurrence.raw] : [],
            ),
          ),
        }));
      return yield* citedBy(
        indexedKey,
        {
          resolve: (citekey) => lookup.resolve(citekey),
          parentOfAnnotation: (key) =>
            lookup.parentOfAnnotation(key)?.indexedKey ?? null,
        },
        { includeNote: () => true, byPath: occurrences },
      );
    });

    const settle = Effect.fn("CitationIndex.waitUntilSettled")(
      function* (timeoutMs: number) {
        if (timeoutMs <= 0) return "timeout" as const;
        yield* Effect.all([whenIndexed, lookupService.whenResolved], {
          concurrency: "unbounded",
        });
        while (pendingScans.size > 0 || storeOps.size > 0) {
          yield* Fiber.awaitAll([
            ...[...pendingScans.values()].map((pending) => pending.fiber),
            ...storeOps,
          ]);
        }
        return "settled" as const;
      },
      (effect, timeoutMs) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: Math.max(0, timeoutMs),
            orElse: () => Effect.succeed("timeout" as const),
          }),
        ),
    );

    const capture = Effect.fn("CitationIndex.capture")(function* (
      timeoutMs: number,
    ) {
      const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;
      for (;;) {
        const remaining = deadline - (yield* Clock.currentTimeMillis);
        if ((yield* settle(remaining)) === "timeout") return null;
        const files = yield* vault.getMarkdownFiles;
        const stale = files.filter(
          (file) => !covered(file) && !failedPaths.has(file.path),
        );
        if (stale.length === 0) {
          return {
            entries: new Map(
              files.flatMap((file) => {
                const entry = covered(file);
                if (!entry) return [];
                const keys = {
                  citekeys: new Set(entry.keys.citekeys),
                  wikilinks: new Set(entry.keys.wikilinks),
                  annotationCitations: new Set(entry.keys.annotationCitations),
                };
                return [[file.path, { keys }] as const];
              }),
            ),
            syntaxes: syntaxes(),
            coverage: getCoverage(),
          };
        }
        const refreshed = yield* Effect.forEach(
          stale,
          (file) => coverFile(file),
          { concurrency: BACKFILL_CONCURRENCY },
        ).pipe(
          Effect.timeoutOption(deadline - (yield* Clock.currentTimeMillis)),
        );
        if (Option.isNone(refreshed)) return null;
      }
    });

    const readAnnotationUses = Effect.fn("CitationIndex.readAnnotationUses")(
      function* (key: string, timeoutMs: number) {
        const captured = yield* capture(timeoutMs);
        if (!captured)
          return { kind: "timeout", coverage: "indexing" } as const;
        const scans = yield* recordsOf(
          [...(pathsByKey.annotations.get(key) ?? [])].filter((path) =>
            captured.entries.has(path),
          ),
        );
        return {
          kind: "ready",
          uses: [...scans]
            .sort(([left], [right]) => comparePaths(left, right))
            .flatMap(([path, scan]) =>
              scan.annotations
                .filter((occurrence) => occurrence.indexedKey === key)
                .map((occurrence) => ({ path, occurrence })),
            ),
          coverage: captured.coverage,
        } as const;
      },
    );

    const readReferences = Effect.fn("CitationIndex.readReferences")(function* (
      path: string,
      timeoutMs: number,
    ) {
      const captured = yield* capture(timeoutMs);
      if (!captured) return { kind: "timeout", coverage: "indexing" } as const;
      const file = yield* vault.getFileByPath(path);
      const scan = captured.entries.has(path)
        ? ((yield* recordsOf([path])).get(path) ?? null)
        : null;
      const document =
        file?.extension === "md"
          ? yield* composeDocument(file, scan, captured)
          : null;
      return { kind: "ready", document } as const;
    });

    const readCitedBy = Effect.fn("CitationIndex.readCitedBy")(function* (
      selector: { key: string } | { citekey: string },
      timeoutMs: number,
    ) {
      const snapshot = yield* capture(timeoutMs);
      if (!snapshot) return { kind: "timeout", coverage: "indexing" } as const;
      const { syntaxes, coverage } = snapshot;
      const paths = [...snapshot.entries.keys()].sort(comparePaths);
      const keysOf = (path: string) => snapshot.entries.get(path)!.keys;
      const linkTargets = new Map<string, string | null>();
      for (const path of paths)
        for (const raw of keysOf(path).wikilinks) {
          const target = yield* indexedKeyOf(raw, path);
          linkTargets.set(`${path}\0${raw}`, target);
        }
      const lookup = yield* lookupService.read({
        citekeys: [
          ...new Set(paths.flatMap((path) => [...keysOf(path).citekeys])),
          ...("citekey" in selector ? [selector.citekey] : []),
        ],
        annotationKeys: [
          ...new Set(
            paths.flatMap((path) => [...keysOf(path).annotationCitations]),
          ),
        ],
        indexedKeys: "key" in selector ? [selector.key] : [],
      });
      let key: string;
      let citekey: string | null;
      if ("key" in selector) {
        key = selector.key;
        citekey = lookup.citekeyOf(key);
      } else {
        citekey = selector.citekey;
        const resolved = lookup.resolve(citekey);
        if (resolved.kind === "missing")
          return { kind: "unresolved", citekey } as const;
        if (resolved.kind === "ambiguous")
          return {
            kind: "ambiguous",
            citekey,
            candidates: resolved.candidates,
          } as const;
        key = resolved.item.indexedKey;
      }
      const joined = yield* joinSources([{ indexedKey: key, linkpath: null }]);
      if (joined.database === "ready" && !joined.presentKeys.has(key))
        return { kind: "missing", key } as const;
      const scans = yield* recordsOf(
        paths.filter((path) => {
          const keys = keysOf(path);
          return (
            [...keys.citekeys].some((raw) =>
              citekeyOccurrenceCites(lookup.resolve(raw), key),
            ) ||
            [...keys.annotationCitations].some(
              (raw) => lookup.parentOfAnnotation(raw)?.indexedKey === key,
            ) ||
            [...keys.wikilinks].some(
              (raw) => linkTargets.get(`${path}\0${raw}`) === key,
            )
          );
        }),
      );
      const captured = [...scans]
        .sort(([left], [right]) => comparePaths(left, right))
        .map(([path, scan]) => ({
          path,
          occurrences: [
            ...scan.citekeys.filter(({ raw }) =>
              keysOf(path).citekeys.has(raw),
            ),
            ...scan.wikilinks.filter(({ raw }) =>
              keysOf(path).wikilinks.has(raw),
            ),
            ...annotationCitations(scan).filter(({ raw }) =>
              keysOf(path).annotationCitations.has(raw),
            ),
          ].sort(compareOccurrences),
        }));
      const groups: CitedByGroup[] = [];
      const omitted = new Set<CitationSyntax>();
      for (const { path, occurrences } of captured) {
        const included: CitationOccurrence[] = [];
        for (const occurrence of occurrences) {
          const cites =
            occurrence.kind === "citekey"
              ? citekeyOccurrenceCites(lookup.resolve(occurrence.raw), key)
              : occurrence.kind === "annotation"
                ? lookup.parentOfAnnotation(occurrence.raw)?.indexedKey === key
                : linkTargets.get(`${path}\0${occurrence.raw}`) === key;
          if (!cites) continue;
          if (syntaxes[occurrence.kind] === "included")
            included.push(occurrence);
          else omitted.add(occurrence.kind);
        }
        if (included.length > 0) groups.push({ path, occurrences: included });
      }
      return {
        kind: "ready",
        groups,
        syntaxes,
        coverage,
        resolution: "fresh" as const,
        omittedSyntaxes: (
          ["citekey", "wikilink", "annotation"] as const
        ).filter((syntax) => omitted.has(syntax)),
        item: {
          key,
          citekey,
          summary: joined.sources.get(key)?.summary ?? null,
        },
      } as const;
    });

    function syntaxes(): CitationSyntaxes {
      return {
        citekey: includePandocCitations ? "included" : "excluded",
        wikilink: includeWikilinkCitations ? "included" : "excluded",
        annotation: includeAnnotationCitations ? "included" : "excluded",
      };
    }

    const omittedDocument = Effect.fn("CitationIndex.omittedDocument")(
      function* (
        scan: Pick<
          AnchoredRecord,
          | "citekeys"
          | "wikilinks"
          | "malformedWikilinks"
          | "annotations"
          | "malformedAnnotationCitations"
        > | null,
        path: string,
        syntaxes: CitationSyntaxes,
      ) {
        const omitted: CitationSyntax[] = [];
        if (syntaxes.citekey === "excluded" && (scan?.citekeys.length ?? 0) > 0)
          omitted.push("citekey");
        if (
          syntaxes.wikilink === "excluded" &&
          (yield* Effect.forEach(
            [
              ...(scan?.wikilinks ?? []),
              ...(scan?.malformedWikilinks.map(
                ({ occurrence }) => occurrence,
              ) ?? []),
            ],
            (occurrence) => resolve(occurrence, path),
            { concurrency: 1 },
          )).some((note) => note !== null)
        )
          omitted.push("wikilink");
        if (
          syntaxes.annotation === "excluded" &&
          (scan?.annotations.some(({ form }) => form === "citation") ||
            (scan?.malformedAnnotationCitations.length ?? 0) > 0)
        )
          omitted.push("annotation");
        return omitted;
      },
    );

    const citationsByPath = Effect.fn("CitationIndex.citationsByPath")(
      function* (
        syntaxes: readonly CitationSyntax[],
      ): Effect.fn.Return<ReadonlyMap<string, readonly CitationKeyRef[]>> {
        const byPath = new Map<string, readonly CitationKeyRef[]>();
        for (const file of yield* vault.getMarkdownFiles) {
          const keys = admittedKeys(covered(file));
          const refs: CitationKeyRef[] = [
            ...(syntaxes.includes("citekey") ? keys.citekeys : []).map(
              (raw) => ({ kind: "citekey" as const, raw }),
            ),
            ...(syntaxes.includes("wikilink") ? keys.wikilinks : []).map(
              (raw) => ({ kind: "wikilink" as const, raw }),
            ),
            ...(syntaxes.includes("annotation")
              ? keys.annotationCitations
              : []
            ).map((raw) => ({ kind: "annotation" as const, raw })),
          ];
          if (refs.length > 0) byPath.set(file.path, refs);
        }
        return byPath;
      },
    );

    const reset = Effect.fn("CitationIndex.reset")(function* () {
      if (stopped) return;
      activeBuildNumber += 1;
      const gate = yield* Deferred.make<void>();
      resetting = gate;
      yield* Fiber.awaitAll(
        [...pendingScans.values()].map((pending) => pending.fiber),
      );
      const covered = [...entries.keys()];
      yield* log("debug", "Citation index reset", { covered: covered.length });
      entries.clear();
      for (const kind of KEY_KINDS) pathsByKey[kind].clear();
      pendingScans.clear();
      generations.clear();
      droppedAt.clear();
      adoptedAt.clear();
      failedPaths.clear();
      backfilled = false;
      backfillFailed = false;
      yield* emit("cited-by-invalidated");
      yield* parser
        .clear(appId)
        .pipe(
          Effect.catch((error) =>
            log("warn", "Failed to clear citation scans", { error }),
          ),
        );
      resetting = null;
      yield* Deferred.succeed(gate, undefined);
      for (const path of covered) yield* emit("changed", path);
      yield* startBackfill();
    });

    const runBackfill = Effect.fn("CitationIndex.runBackfill")(function* () {
      const activeBuild = activeBuildNumber;
      if (backfillBuild === activeBuild) return;
      backfillBuild = activeBuild;
      yield* log("debug", "Citation index backfill started", {
        build: activeBuild,
      });
      yield* backfill(activeBuild).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
          return Effect.gen(function* () {
            yield* log("error", "Citation index backfill failed", {
              error: cause,
            });
            if (!stale(activeBuild)) backfillFailed = true;
          });
        }),
      );
      if (stopped || activeBuild !== activeBuildNumber) return;
      yield* log("debug", "Citation index backfilled", {
        count: entries.size,
      });
      backfilled = true;
      yield* emit("backfilled");
    });

    const backfill = Effect.fn("CitationIndex.backfill")(function* (
      build: number,
    ) {
      const markdownFiles = yield* vault.getMarkdownFiles;
      yield* coverFiles(markdownFiles, build);
      if (stale(build)) return;
      const present = new Set(
        (yield* vault.getMarkdownFiles).map((file) => file.path),
      );
      for (const path of entries.keys().toArray()) {
        if (!present.has(path)) yield* drop(path);
      }
    });

    const coverFiles = (files: readonly TFile[], build: number) =>
      Effect.forEach(
        files,
        (file) =>
          Effect.gen(function* () {
            if (stale(build)) return;
            yield* coverFile(file, true, build).pipe(
              Effect.catch((error) =>
                Effect.gen(function* () {
                  if (stale(build)) return;
                  yield* setFailure(file.path, scanFailureOf(error));
                  yield* log("warn", "Citation backfill could not parse note", {
                    path: file.path,
                    error,
                  });
                }),
              ),
            );
          }),
        { concurrency: BACKFILL_CONCURRENCY, discard: true },
      );

    const coverFilesWithoutWorker = Effect.gen(function* () {
      const files: TFile[] = [];
      for (const [path, failure] of failedPaths.entries().toArray()) {
        if (failure !== "no-worker") continue;
        yield* setFailure(path, null);
        const file = yield* vault.getFileByPath(path);
        if (file) files.push(file);
      }
      yield* coverFiles(files, activeBuildNumber);
    });

    function stale(build: number): boolean {
      return stopped || build !== activeBuildNumber;
    }

    const scan = Effect.fnUntraced(function* (
      file: TFile,
      body: string,
      measure = false,
    ) {
      const { path } = file;
      const { mtime, size } = file.stat;
      const generation = ++nextGeneration;
      const measurement =
        __DEV__ && measure ? beginMeasuredScan(path, generation) : undefined;
      const activeBuild = activeBuildNumber;
      const previous = pendingScans.get(path);
      generations.set(path, generation);
      const superseded = () =>
        stale(activeBuild) || (droppedAt.get(pending.path) ?? -1) > generation;
      const pending: PendingScan = {
        path,
        generation,
        detached: yield* Deferred.make<void>(),
        fiber: yield* Effect.forkIn(
          Effect.gen(function* () {
            if (previous) yield* Fiber.await(previous.fiber);
            if (!stale(activeBuild) && resetting)
              yield* Deferred.await(resetting);
            if (
              stale(activeBuild) ||
              generations.get(pending.path) !== generation
            )
              return null;
            if (measurement) measurement.requestAt = measurement.now();
            const request = { path, generation, text: body, mtime, size };
            const answer = yield* parser.index(appId, request);
            if (superseded()) return null;
            const applyAt = measurement?.now() ?? 0;
            let entry = applyAnswer(pending.path, answer);
            if (!entry) {
              yield* log("debug", "Citation index keys drifted", {
                path: pending.path,
              });
              const full = yield* parser.index(appId, {
                ...request,
                fullKeys: true,
              });
              if (superseded()) return null;
              entry = replaceEntry(pending.path, full, full.keys ?? NO_KEYS);
            }
            if (measurement)
              measurement.timings.updateMs = measurement.now() - applyAt;
            if (!answer.persisted)
              yield* log("error", "Failed to persist a citation scan", {
                path: pending.path,
                error: answer.error,
              });
            yield* setFailure(pending.path, null);
            if (answer.changed)
              yield* emit("changed", pending.path, answer.shifts);
            measurement?.finish();
            return entry;
          }).pipe(
            Effect.catch((error) =>
              setFailure(pending.path, scanFailureOf(error)).pipe(
                Effect.andThen(() => {
                  const retained = entries.get(pending.path);
                  return retained
                    ? log(
                        "warn",
                        "Citation parse failed; retaining saved scan",
                        { path: pending.path, error },
                      ).pipe(Effect.as(retained))
                    : Effect.fail(error);
                }),
              ),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (pendingScans.get(pending.path) === pending)
                  pendingScans.delete(pending.path);
              }),
            ),
          ),
          scope,
        ),
      };
      pendingScans.set(path, pending);
      return yield* joinPending(pending).pipe(
        Effect.catchCauseIf(
          (cause) => Cause.hasInterruptsOnly(cause),
          () => Effect.succeed(null),
        ),
      );
    });

    function getCoverage(): CitationCoverage {
      if (!backfilled) return "indexing";
      return backfillFailed || failedPaths.size > 0 ? "degraded" : "complete";
    }

    const setFailure = Effect.fnUntraced(function* (
      path: string,
      failure: ScanFailure | null,
    ) {
      const coverage = getCoverage();
      if (failure) failedPaths.set(path, failure);
      else failedPaths.delete(path);
      if (getCoverage() !== coverage) yield* emit("cited-by-invalidated");
    });

    function covered(file: TFile): IndexEntry | null {
      const entry = entries.get(file.path);
      if (!entry) return null;
      const { mtime, size } = file.stat;
      return (entry.mtime === mtime && entry.size === size) ||
        pendingScans.has(file.path) ||
        failedPaths.has(file.path)
        ? entry
        : null;
    }

    const coverFile = Effect.fnUntraced(function* (
      file: TFile,
      fresh: boolean = false,
      build: number = activeBuildNumber,
    ): Effect.fn.Return<IndexEntry | null, VaultError | ParseError> {
      while (!stale(build)) {
        if (!(yield* vault.getFileByPath(file.path))) return null;
        const known = covered(file);
        if (!fresh && known && known.scannerRevision !== SCANNER_REVISION)
          return known;
        const pending = pendingScans.get(file.path);
        if (pending) {
          yield* joinPending(pending).pipe(
            Effect.catchCauseIf(
              (cause) => Cause.hasInterruptsOnly(cause),
              () => Effect.void,
            ),
          );
          continue;
        }
        if (failedPaths.has(file.path)) return known;
        if (known && (!fresh || known.scannerRevision === SCANNER_REVISION))
          return known;
        if (!(yield* vault.getFileByPath(file.path))) return null;
        const path = file.path;
        const generation = generations.get(path);
        const { mtime, size } = file.stat;
        const body = yield* vault.cachedRead(file);
        if (stale(build)) return null;
        if (
          file.path !== path ||
          generations.get(path) !== generation ||
          file.stat.mtime !== mtime ||
          file.stat.size !== size
        )
          continue;
        if (!(yield* vault.getFileByPath(path))) return null;
        yield* scan(file, body);
      }
      return null;
    });

    const background = Effect.fnUntraced(function* (
      effect: Effect.Effect<void, ParseError>,
      message: string,
      path: string,
    ) {
      const fiber = yield* effect.pipe(
        Effect.catch((error) => log("error", message, { path, error })),
        Effect.forkIn(scope, { startImmediately: true }),
      );
      storeOps.add(fiber);
      fiber.addObserver(() => storeOps.delete(fiber));
    });

    const drop = Effect.fn("CitationIndex.drop")(function* (path: string) {
      yield* setFailure(path, null);
      const generation = ++nextGeneration;
      generations.set(path, generation);
      droppedAt.set(path, generation);
      const pending = pendingScans.get(path);
      if (pending) {
        pendingScans.delete(path);
        yield* Deferred.succeed(pending.detached, undefined);
      }
      const entry = removeEntry(path);
      yield* background(
        parser.drop(appId, path),
        "Failed to drop a citation scan",
        path,
      );
      if (entry && !entry.empty) yield* emit("changed", path);
    });

    const move = Effect.fn("CitationIndex.move")(function* (
      oldPath: string,
      path: string,
    ) {
      const failure = failedPaths.get(oldPath);
      if (failure) {
        failedPaths.delete(oldPath);
        failedPaths.set(path, failure);
      }
      const generation = ++nextGeneration;
      generations.set(oldPath, generation);
      droppedAt.set(oldPath, generation);
      adoptedAt.set(path, generation);
      const pending = pendingScans.get(oldPath);
      if (pending) {
        pendingScans.delete(oldPath);
        pending.path = path;
        pendingScans.set(path, pending);
        generations.set(path, pending.generation);
      }
      const entry = removeEntry(oldPath);
      if (entry) adoptEntry(path, entry);
      yield* background(
        parser.move(appId, oldPath, path),
        "Failed to move a citation scan",
        path,
      );
      if (entry && !entry.empty) yield* emit("changed", path);
    });

    function admitted(scan: CitationRecord | null, choices = syntaxes()) {
      return {
        annotations:
          choices.annotation === "included" ? annotationCitations(scan) : [],
        malformedAnnotations:
          choices.annotation === "included"
            ? (scan?.malformedAnnotationCitations ?? [])
            : [],
        citekeys: choices.citekey === "included" ? (scan?.citekeys ?? []) : [],
        wikilinks: {
          occurrences:
            choices.wikilink === "included" ? (scan?.wikilinks ?? []) : [],
          malformed:
            choices.wikilink === "included"
              ? (scan?.malformedWikilinks ?? [])
              : [],
        },
      };
    }

    function admittedKeys(
      entry: IndexEntry | null | undefined,
      choices = syntaxes(),
    ) {
      return {
        citekeys:
          choices.citekey === "included"
            ? [...(entry?.keys.citekeys ?? [])]
            : [],
        wikilinks:
          choices.wikilink === "included"
            ? [...(entry?.keys.wikilinks ?? [])]
            : [],
        annotationCitations:
          choices.annotation === "included"
            ? [...(entry?.keys.annotationCitations ?? [])]
            : [],
      };
    }

    function citationKeys(): string[] {
      return [...pathsByKey.citekeys.keys()];
    }

    function annotationCitationKeys(): string[] {
      return [...pathsByKey.annotationCitations.keys()];
    }

    const getAnnotationUses = Effect.fn("CitationIndex.getAnnotationUses")(
      function* (
        indexedKey: string,
      ): Effect.fn.Return<readonly AnnotationUse[], ParseError> {
        const paths = [...(pathsByKey.annotations.get(indexedKey) ?? [])].sort(
          (left, right) => left.localeCompare(right),
        );
        const scans = yield* recordsOf(paths);
        return paths.flatMap((path) =>
          (scans.get(path)?.annotations ?? [])
            .filter((occurrence) => occurrence.indexedKey === indexedKey)
            .map((occurrence) => ({ path, occurrence })),
        );
      },
    );

    function entryAt(path: string): IndexEntry {
      const known = entries.get(path);
      if (known) return known;
      const entry: IndexEntry = {
        path,
        mtime: 0,
        size: 0,
        scannerRevision: 0,
        empty: true,
        keys: {
          citekeys: new Set(),
          wikilinks: new Set(),
          annotations: new Set(),
          annotationCitations: new Set(),
        },
        digest: new KeyDigest(),
      };
      entries.set(path, entry);
      return entry;
    }

    function addKey(entry: IndexEntry, kind: KeyKind, key: string) {
      if (entry.keys[kind].has(key)) return;
      entry.keys[kind].add(key);
      entry.digest.add(kind, key);
      link(entry.path, kind, key);
    }

    function removeKey(entry: IndexEntry, kind: KeyKind, key: string) {
      if (!entry.keys[kind].delete(key)) return;
      entry.digest.remove(kind, key);
      unlink(entry.path, kind, key);
    }

    function link(path: string, kind: KeyKind, key: string) {
      const paths = pathsByKey[kind].get(key) ?? new Set<string>();
      paths.add(path);
      pathsByKey[kind].set(key, paths);
    }

    function unlink(path: string, kind: KeyKind, key: string) {
      const paths = pathsByKey[kind].get(key);
      paths?.delete(path);
      if (paths?.size === 0) pathsByKey[kind].delete(key);
    }

    function setMeta(
      entry: IndexEntry,
      meta: Pick<IndexEntry, "mtime" | "size" | "scannerRevision" | "empty">,
    ) {
      entry.mtime = meta.mtime;
      entry.size = meta.size;
      entry.scannerRevision = meta.scannerRevision;
      entry.empty = meta.empty;
    }

    function applyAnswer(path: string, answer: IndexAnswer): IndexEntry | null {
      const entry = entryAt(path);
      setMeta(entry, answer);
      for (const kind of KEY_KINDS) {
        for (const key of answer[kind].removed) removeKey(entry, kind, key);
        for (const key of answer[kind].added) addKey(entry, kind, key);
      }
      return entry.digest.value === answer.digest ? entry : null;
    }

    function replaceEntry(
      path: string,
      meta: Pick<IndexEntry, "mtime" | "size" | "scannerRevision" | "empty">,
      keys: IndexedKeys,
    ): IndexEntry {
      removeEntry(path);
      const entry = entryAt(path);
      setMeta(entry, meta);
      for (const kind of KEY_KINDS)
        for (const key of keys[kind]) addKey(entry, kind, key);
      return entry;
    }

    function adoptEntry(path: string, entry: IndexEntry) {
      removeEntry(path);
      entry.path = path;
      entries.set(path, entry);
      for (const kind of KEY_KINDS)
        for (const key of entry.keys[kind]) link(path, kind, key);
    }

    function removeEntry(path: string): IndexEntry | undefined {
      const entry = entries.get(path);
      if (!entry) return undefined;
      entries.delete(path);
      for (const kind of KEY_KINDS)
        for (const key of entry.keys[kind]) unlink(path, kind, key);
      return entry;
    }

    const citedBy = Effect.fn("CitationIndex.citedBy")(function* (
      indexedKey: string,
      {
        resolve,
        parentOfAnnotation,
      }: {
        resolve: (citekey: string) => CitekeyResolution | null;
        parentOfAnnotation: (key: string) => string | null;
      },
      {
        includeNote,
        byPath,
        anchors,
      }: {
        includeNote: (file: TFile) => boolean;
        byPath: ReadonlyMap<string, readonly CitationKeyRef[]>;
        anchors?: Map<string, string>;
      },
    ) {
      const files = (yield* vault.getMarkdownFiles)
        .filter(includeNote)
        .sort((a, b) => comparePaths(a.path, b.path));
      const cited = new Map<string, Set<string>>();
      for (const file of files) {
        const refs = new Set<string>();
        for (const { kind, raw } of byPath.get(file.path) ?? []) {
          const cites =
            kind === "citekey"
              ? citekeyOccurrenceCites(resolve(raw), indexedKey)
              : kind === "annotation"
                ? parentOfAnnotation(raw) === indexedKey
                : (yield* indexedKeyOf(raw, file.path)) === indexedKey;
          if (cites) refs.add(`${kind}\0${raw}`);
        }
        if (refs.size > 0) cited.set(file.path, refs);
      }
      const scans = yield* recordsOf([...cited.keys()]);
      const groups: CitedByGroup[] = [];
      for (const [path, refs] of cited) {
        const selected = admitted(scans.get(path) ?? null);
        const occurrences = [
          ...selected.citekeys,
          ...selected.wikilinks.occurrences,
          ...selected.annotations,
        ].filter(({ kind, raw }) => refs.has(`${kind}\0${raw}`));
        occurrences.sort(compareOccurrences);
        if (occurrences.length > 0) {
          groups.push({ path, occurrences });
          const anchored = scans.get(path)?.anchors;
          if (anchored !== undefined) anchors?.set(path, anchored);
        }
      }
      const status = (yield* lookupService.current).status;
      return {
        groups,
        coverage: getCoverage(),
        resolution: status === "pending" ? null : status,
        pack: yield* packRefusal,
      };
    });

    function citekeyOccurrenceCites(
      resolved: CitekeyResolution | null,
      indexedKey: string,
    ): boolean {
      if (resolved === null) return false;
      switch (resolved.kind) {
        case "missing":
          return false;
        case "unique":
          return resolved.item.indexedKey === indexedKey;
        case "ambiguous":
          return resolved.candidates.some(
            (candidate) => candidate.indexedKey === indexedKey,
          );
      }
    }

    const resolve = Effect.fn("CitationIndex.resolve")(function* (
      occurrence: CitationOccurrence,
      sourcePath: string,
      lookup?: CitationLookupAnswer,
    ) {
      if (occurrence.kind === "wikilink") {
        const indexedKey = yield* indexedKeyOf(occurrence.raw, sourcePath);
        return indexedKey ? { indexedKey, linkpath: occurrence.raw } : null;
      }
      if (occurrence.kind === "annotation") {
        const parent = lookup!.parentOfAnnotation(occurrence.raw);
        if (!parent) return null;
        const [note] = yield* noteIndex.getNotesByItemKey(parent.indexedKey);
        return { indexedKey: parent.indexedKey, linkpath: note?.path ?? null };
      }
      const resolved = lookup!.resolve(occurrence.raw);
      const item = resolved.kind === "unique" ? resolved.item : null;
      if (!item) return null;
      const [note] = yield* noteIndex.getNotesByItemKey(item.indexedKey);
      return { indexedKey: item.indexedKey, linkpath: note?.path ?? null };
    });

    const applySettings = Effect.fn("CitationIndex.applySettings")(function* (
      settings: Readonly<Settings>,
    ) {
      const nextPandoc = settings["citation.pandoc-citations"];
      const nextWikilinks = settings["citation.wikilink-citations"];
      const nextAnnotations = settings["citation.annotation-citations"];
      const membershipChanged =
        nextPandoc !== includePandocCitations ||
        nextWikilinks !== includeWikilinkCitations ||
        nextAnnotations !== includeAnnotationCitations;
      if (!membershipChanged) return;
      includePandocCitations = nextPandoc;
      includeWikilinkCitations = nextWikilinks;
      includeAnnotationCitations = nextAnnotations;
      yield* log("debug", "Citation source membership changed", {
        pandocCitations: nextPandoc,
        wikilinkCitations: nextWikilinks,
        annotationCitations: nextAnnotations,
      });
      yield* emit("membership-changed");
    });

    const startBackfill = Effect.fnUntraced(function* () {
      if (!stopped)
        yield* Deferred.await(restored).pipe(
          Effect.andThen(runBackfill()),
          recover,
          Effect.forkIn(scope, { startImmediately: true }),
        );
    });
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        stopped = true;
        yield* Scope.close(scope, Exit.void);
        yield* publishState();
      }),
    );
    const intake = yield* obsidianEvents<{
      metadata: [MetadataEvent];
      rename: [Extract<VaultEvent, { _tag: "rename" }>];
      layoutReady: [];
    }>().pipe(Scope.provide(scope));
    yield* intake
      .consume((event) =>
        Effect.gen(function* () {
          switch (event.type) {
            case "metadata": {
              const [change] = event.args;
              let start: number | undefined;
              if (change._tag === "changed") {
                if (!isMarkdownFile(change.file)) return;
                if (__DEV__) start = scanMeasurementClock(change.file.path)?.();
                yield* scan(change.file, change.data, start !== undefined).pipe(
                  recover,
                  Effect.forkIn(scope, { startImmediately: true }),
                );
              } else if (change._tag === "deleted")
                yield* drop(change.file.path);
              if (start !== undefined && change._tag === "changed") {
                const measurement = observedScan(change.file.path);
                if (measurement)
                  measurement.timings.intakeMs = measurement.now() - start;
              }
              break;
            }
            case "rename": {
              const [{ file, oldPath }] = event.args;
              yield* move(oldPath, file.path);
              yield* emit("cited-by-invalidated");
              break;
            }
            case "layoutReady":
              yield* startBackfill();
              break;
          }
        }),
      )
      .pipe(Effect.forkIn(scope, { startImmediately: true }));
    yield* forkEach(metadata.changes, intake.callback("metadata")).pipe(
      Scope.provide(scope),
    );
    yield* forkEach(
      filterTag(vault.changes, "rename"),
      intake.callback("rename"),
    ).pipe(Scope.provide(scope));
    yield* forkEach(settings.changes, applySettings).pipe(Scope.provide(scope));
    const restore = Effect.gen(function* () {
      const since = nextGeneration;
      const loaded = yield* parser.restore(appId);
      const touched = (path: string) =>
        (droppedAt.get(path) ?? -1) > since ||
        (adoptedAt.get(path) ?? -1) > since;
      for (const path of entries.keys().toArray())
        if (!touched(path)) removeEntry(path);
      for (const restoredPath of loaded)
        if (!touched(restoredPath.path))
          replaceEntry(restoredPath.path, restoredPath, restoredPath);
      yield* log("debug", "Citation index store loaded", {
        count: loaded.length,
      });
      yield* emit("cited-by-invalidated");
    }).pipe(recover, Effect.ensuring(Deferred.succeed(restored, undefined)));
    yield* forkEach(
      parser.states.pipe(Stream.filter(({ state }) => state === "live")),
      () =>
        Effect.andThen(
          restore,
          coverFilesWithoutWorker.pipe(recover, Effect.forkIn(scope)),
        ),
    ).pipe(Scope.provide(scope));
    yield* forkEach(
      Stream.merge(parser.states, db.changes).pipe(
        Stream.mapEffect(() => packRefusal),
        Stream.changesWith(sameRefusal),
      ),
      () => emit("cited-by-invalidated"),
    ).pipe(Scope.provide(scope));
    yield* workspace.layoutReady.pipe(
      Effect.andThen(Effect.sync(() => intake.callback("layoutReady")())),
      Effect.forkIn(scope, { startImmediately: true }),
    );
    return {
      ...(__DEV__ ? { observeScanTimings } : {}),
      current,
      changes,
      events,
      observeCitedBy,
      citedBy: (indexedKey: string): Stream.Stream<CitedBySnapshot> =>
        Stream.callback<CitedBySnapshot>((queue) =>
          Effect.gen(function* () {
            const stop = yield* observeCitedBy(indexedKey, (snapshot) => {
              Queue.offerUnsafe(queue, snapshot);
            });
            yield* Effect.addFinalizer(() => Effect.sync(stop));
          }),
        ),
      readAnnotationUses,
      readReferences,
      readCitedBy,
      waitUntilSettled: settle,
      syntaxes: Effect.fn("CitationIndex.syntaxes")(function* (
        ...args: Parameters<typeof syntaxes>
      ) {
        return yield* Effect.sync(() => syntaxes(...args));
      }),
      citationKeys: Effect.fn("CitationIndex.citationKeys")(function* (
        ...args: Parameters<typeof citationKeys>
      ) {
        return yield* Effect.sync(() => citationKeys(...args));
      }),
      annotationCitationKeys: Effect.fn("CitationIndex.annotationCitationKeys")(
        function* (...args: Parameters<typeof annotationCitationKeys>) {
          return yield* Effect.sync(() => annotationCitationKeys(...args));
        },
      ),
      getAnnotationUses,
      citationsByPath,
      getFileScan,
      getDocumentCitationSet,
      followDocument,
      citedItems,
      getParsedNote: Effect.fn("CitationIndex.getParsedNote")(parsedNote),
      getCitationDocument,
      whenIndexed,
      whenRestored: Deferred.await(restored).pipe(
        Effect.withSpan("CitationIndex.whenRestored"),
      ),
      getCitedBy,
      reset: Effect.gen(function* () {
        const write = yield* reset().pipe(
          Effect.uninterruptible,
          Effect.forkIn(scope, { startImmediately: true }),
        );
        yield* Fiber.join(write);
      }).pipe(Effect.withSpan("CitationIndex.reset")),
    };
  }).pipe(withLogCategory("citation-index"));
}

function isMarkdownFile(file: TAbstractFile): file is TFile {
  return file instanceof TFile && file.extension === "md";
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareOccurrences(
  a: CitationOccurrence,
  b: CitationOccurrence,
): number {
  return a.position.start.offset - b.position.start.offset !== 0
    ? a.position.start.offset - b.position.start.offset
    : a.position.end.offset - b.position.end.offset !== 0
      ? a.position.end.offset - b.position.end.offset
      : comparePaths(a.raw, b.raw);
}
