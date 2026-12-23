import type { NoReading, PdfTextState } from "#obsidian/pdf-text/service.ts";
import type { Scope } from "effect";
import {
  Clock,
  Effect,
  Equal,
  Layer,
  Queue,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { open, stat } from "node:fs/promises";

import { encodeRecord } from "@zotlit/db/pdf-record";
import type { StoredPdfs } from "@zotlit/db/pdf-text";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { extractPageStructure } from "@zotlit/pdf-structure/record";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { windowFocus } from "@zotlit/plugin-services/obsidian/library-source/focus.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { DocumentSource, ReaderApi } from "@zotlit/reader-api";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  LibraryPdf,
  PdfTextRecord,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import { PdfTextReading } from "#obsidian/pdf-text/service.ts";
import { ReaderConnection } from "#obsidian/reader-connection/service.ts";

const HASH_BYTES = 2 ** 20;

/** A search that is open answers again at each publication. */
const PUBLISH_EVERY_MS = 3_000;

const INDEX_WAIT = "1 minute";

type Outcome = "searchable" | "noText" | "unreadFileMissing" | "unread";

class PdfUnread extends Schema.TaggedError<
  PdfUnread,
  { readonly brand: unique symbol }
>()("PdfUnread", {
  reason: Schema.String,
  cause: Schema.Defect(),
}) {}

const reasonOf = (cause: unknown): string =>
  typeof cause === "object" &&
  cause !== null &&
  "reason" in cause &&
  typeof cause.reason === "string"
    ? cause.reason
    : "failed";

const attempt = <A>(run: (signal: AbortSignal) => PromiseLike<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => PdfUnread.make({ reason: reasonOf(cause), cause }),
  });

/** The next try on the same bytes fails in the same way. */
const LASTING_REASONS: ReadonlySet<string> = new Set([
  "invalid",
  "password-required",
  "too-large",
  "page-failed",
]);

const NO_TEXT: PdfTextRecord = { parts: [], pageCount: 0, textPages: 0 };

const outcomeOf = (held: LibraryPdf["held"]): Outcome =>
  held === null ? "unread" : held.searchable ? "searchable" : "noText";

const outcomeWithoutFile = (held: LibraryPdf["held"]): Outcome =>
  held === null ? "unreadFileMissing" : outcomeOf(held);

const noReadingState = (
  _tag: NoReading["_tag"],
  { searchable, waiting }: StoredPdfs,
): PdfTextState =>
  waiting > 0
    ? {
        _tag: "Preparing",
        waiting,
        searchable,
        noText: 0,
        unreadFileMissing: 0,
      }
    : { _tag, searchable };

const stampOf = ({ size, mtimeMs }: Stats) => ({
  size,
  modifiedMs: Math.trunc(mtimeMs),
});

const md5Of = Effect.fnUntraced(function* (file: FileHandle) {
  const hash = createHash("md5");
  const buffer = new Uint8Array(HASH_BYTES);
  for (;;) {
    const { bytesRead } = yield* attempt(() =>
      file.read(buffer, 0, HASH_BYTES),
    );
    if (bytesRead === 0) return hash.digest("hex");
    hash.update(buffer.subarray(0, bytesRead));
  }
});

const extract = Effect.fnUntraced(function* (
  api: ReaderApi,
  file: FileHandle,
  {
    key,
    size,
    md5,
  }: { readonly key: string; readonly size: number; readonly md5: string },
): Effect.fn.Return<PdfTextRecord, PdfUnread, Scope.Scope> {
  let fileFailed = false;
  const source: DocumentSource = {
    kind: "ranged",
    key,
    name: key,
    size,
    read: async (offset, length) => {
      const buffer = new Uint8Array(length);
      try {
        const { bytesRead } = await file.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      } catch (cause) {
        fileFailed = true;
        throw cause;
      }
    },
  };
  const document_ = yield* Effect.acquireDisposable(
    attempt((signal) => api.loadDocument(source, { signal })),
  );
  const record = yield* attempt((signal) =>
    extractPageStructure(document_.proxy, {
      contentHash: md5,
      pause: async () => {
        signal.throwIfAborted();
        if (fileFailed || !document_.current())
          throw new Error("The PDF closed before its pages were read");
        await yieldToMain();
      },
    }),
  ).pipe(
    Effect.mapError((error) =>
      fileFailed || !document_.current()
        ? error
        : PdfUnread.make({ reason: "page-failed", cause: error.cause }),
    ),
  );
  return {
    parts: encodeRecord(record),
    pageCount: record.pages.length,
    textPages: record.pages.filter(
      (page) => page.status === "read" && page.lines.length > 0,
    ).length,
  };
});

export const layerPdfTextReading = Layer.effect(
  PdfTextReading,
  Effect.gen(function* () {
    const { reads, ...zotero } = yield* ZoteroReads;
    const connection = yield* ReaderConnection;
    const files = yield* AttachmentResolver;
    const settings = yield* PluginSettings;
    const workspace = yield* Workspace;
    const state = yield* SubscriptionRef.make<PdfTextState | null>(null);
    const relist = yield* Queue.sliding<void>(1);
    const restarts = yield* SubscriptionRef.make(0);
    const readsPdfs = Effect.map(
      settings.current,
      (current) => current["search.read-pdfs"],
    );

    const check = Effect.fnUntraced(function* ({
      indexedKey,
      held,
    }: LibraryPdf) {
      const place = yield* files.lookup(indexedKey, { wait: INDEX_WAIT });
      if (place.kind !== "resolved")
        return { outcome: outcomeWithoutFile(held), path: null };
      const path = place.absolutePath;
      const found = yield* attempt(() => stat(path)).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (found === null)
        return { outcome: outcomeWithoutFile(held), path: null };
      const { size, modifiedMs } = stampOf(found);
      return held?.size === size && held.modifiedMs === modifiedMs
        ? { outcome: outcomeOf(held), path: null }
        : { outcome: "unread" as const, path };
    });

    const keep = Effect.fnUntraced(function* (
      api: ReaderApi,
      { itemID, libraryID, key, indexedKey, held }: LibraryPdf,
      path: string,
    ) {
      const file = yield* Effect.acquireRelease(
        attempt(() => open(path)),
        (opened) => Effect.promise(() => opened.close()),
      ).pipe(Effect.orElseSucceed(() => null));
      if (file === null) return outcomeWithoutFile(held);
      const found = yield* attempt(() => file.stat());
      const { size, modifiedMs } = stampOf(found);
      const md5 = yield* md5Of(file);
      const known = { itemID, libraryID, key, size, modifiedMs, md5 };
      const sameBytes = yield* reads.KeepPdfText({ file: known });
      if (sameBytes !== null) return outcomeOf(sameBytes);
      const record = yield* extract(api, file, {
        key: indexedKey,
        size,
        md5,
      }).pipe(
        Effect.catchIf(
          ({ reason }) => LASTING_REASONS.has(reason),
          (error) =>
            Effect.logWarning("ZotLit Reader cannot read a PDF").pipe(
              Effect.annotateLogs({
                attachmentKey: indexedKey,
                reason: error.reason,
                error,
              }),
              Effect.as(NO_TEXT),
            ),
        ),
      );
      const kept = yield* reads.KeepPdfText({ file: known, record });
      return outcomeOf(kept);
    }, Effect.scoped);

    /** The store indexes the texts by itself, and tells nobody when it ends. */
    const publishUntilIndexed = Effect.fnUntraced(function* <E>(
      publish: Effect.Effect<boolean, E>,
    ) {
      while ((yield* publish) && (yield* Queue.size(relist)) === 0)
        yield* Effect.sleep(PUBLISH_EVERY_MS);
    });

    const pass = Effect.fnUntraced(function* (api: ReaderApi) {
      const pdfs = yield* reads.LibraryPdfs();
      if (pdfs === null) {
        yield* SubscriptionRef.set(state, null);
        return;
      }
      const outcomes = new Map(
        pdfs.map(({ indexedKey, held }) => [indexedKey, outcomeOf(held)]),
      );
      let published = yield* Clock.currentTimeMillis;
      const publish = Effect.gen(function* () {
        const count = {
          searchable: 0,
          noText: 0,
          unreadFileMissing: 0,
          unread: 0,
        };
        for (const outcome of outcomes.values()) count[outcome]++;
        const { unread, ...known } = count;
        const total = pdfs.length;
        const unindexed = yield* reads.PdfTextProgress({
          done: total - unread,
          total,
        });
        // The text of a changed file can wait while its PDF counts as unread.
        const searchable = Math.max(0, known.searchable - unindexed);
        const waiting = unread + known.searchable - searchable;
        yield* SubscriptionRef.set(
          state,
          waiting > 0
            ? { _tag: "Preparing", waiting, ...known, searchable }
            : { _tag: "Done", ...known },
        );
        published = yield* Clock.currentTimeMillis;
        return unindexed > 0;
      });
      const changedPdfs: { readonly pdf: LibraryPdf; readonly path: string }[] =
        [];
      for (const pdf of pdfs) {
        const { outcome, path } = yield* check(pdf);
        outcomes.set(pdf.indexedKey, outcome);
        if (path !== null) changedPdfs.push({ pdf, path });
      }
      const indexes = yield* publish;
      for (const { pdf, path } of changedPdfs) {
        const outcome = yield* keep(api, pdf, path).pipe(
          Effect.catch((error) =>
            Effect.logWarning("The text of a PDF could not be read").pipe(
              Effect.annotateLogs({
                attachmentKey: pdf.indexedKey,
                problem: error.message,
                error,
              }),
              Effect.as<Outcome>("noText"),
            ),
          ),
        );
        outcomes.set(pdf.indexedKey, outcome);
        if ((yield* Clock.currentTimeMillis) - published >= PUBLISH_EVERY_MS)
          yield* publish;
        if ((yield* Queue.size(relist)) > 0) break;
      }
      if (indexes || changedPdfs.length > 0)
        yield* publishUntilIndexed(publish);
    });

    // A file that Zotero downloads changes no path, and a new PDF has no path before the resolver reads the library again.
    yield* forkEach(
      Stream.mergeAll(
        [
          changed(zotero),
          files.resolutionsChanged,
          settings.changes.pipe(
            Stream.map((current) => current["search.read-pdfs"]),
            Stream.changes,
            Stream.drop(1),
            Stream.map(() => undefined),
          ),
        ],
        { concurrency: "unbounded" },
      ),
      () => Queue.offer(relist, undefined),
    );

    const storedTexts = reads
      .StoredPdfTexts()
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("The texts of the PDFs could not be found").pipe(
            Effect.annotateLogs({ problem: error.message, error }),
            Effect.as(null),
          ),
        ),
      );

    // Another vault can add or delete texts.
    yield* forkEach(
      windowFocus(workspace.changes, workspace.windows).pipe(
        Stream.filter((focused) => focused),
        Stream.mapEffect(() => SubscriptionRef.get(state)),
      ),
      Effect.fnUntraced(function* (now) {
        if (now === null) return;
        if (now._tag === "Done") {
          const stored = yield* storedTexts;
          if (stored === null) return;
          // No signal tells that the disk of a missing file is there again.
          if (
            now.unreadFileMissing === 0 &&
            stored.searchable >= now.searchable
          )
            return;
        }
        yield* Queue.offer(relist, undefined);
      }),
    );

    const publishNoReading = Effect.fnUntraced(function* (
      _tag: NoReading["_tag"],
    ) {
      const stored = yield* storedTexts;
      const next = stored && noReadingState(_tag, stored);
      const now = yield* SubscriptionRef.get(state);
      if (!Equal.equals(now, next)) yield* SubscriptionRef.set(state, next);
      return next?._tag === "Preparing";
    });

    const follow = (api: ReaderApi | null) =>
      Effect.gen(function* () {
        if (api === null)
          return yield* publishUntilIndexed(publishNoReading("NoReader"));
        const on = yield* readsPdfs;
        if (!on) return yield* publishUntilIndexed(publishNoReading("Off"));
        yield* pass(api).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "The PDFs of the library could not be listed",
            ).pipe(Effect.annotateLogs({ problem: error.message, error })),
          ),
        );
      }).pipe(Effect.andThen(Queue.take(relist)), Effect.forever);

    const readers = connection.changes.pipe(
      Stream.map((reader) =>
        reader.status === "connected" ? reader.api : null,
      ),
      Stream.changes,
    );

    yield* readers.pipe(
      Stream.zipLatest(SubscriptionRef.changes(restarts)),
      Stream.switchMap(([api]) => Stream.fromEffect(follow(api))),
      Stream.runDrain,
      Effect.forkScoped,
    );

    return PdfTextReading.of({
      changes: SubscriptionRef.changes(state),
      storedBytes: reads
        .PdfTextBytes()
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "The size of the texts of the PDFs could not be read",
            ).pipe(
              Effect.annotateLogs({ problem: error.message, error }),
              Effect.as(0),
            ),
          ),
        ),
      deleteTexts: settings
        .update({ "search.read-pdfs": false })
        .pipe(
          Effect.andThen(reads.DeletePdfTexts()),
          Effect.andThen(
            SubscriptionRef.update(restarts, (count) => count + 1),
          ),
        ),
    });
  }).pipe(withLogCategory("pdf-text")),
);
