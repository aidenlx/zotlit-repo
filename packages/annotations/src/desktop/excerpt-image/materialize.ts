import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import type { MaterializedExcerpt } from "#obsidian/excerpt-image/note-excerpts.ts";
import type { ExcerptOutcome } from "#obsidian/excerpt-image/service.ts";
import type { ExcerptPlace } from "#obsidian/excerpt-image/vault-image.ts";
import {
  Cause,
  Effect,
  Exit,
  FileSystem,
  RcMap,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";

import { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { ZoteroFileProblem } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";

import { usableExcerptPng } from "./png.ts";

import {
  detectExcerptImageFormat,
  isExcerptImage,
  isExcerptPayload,
} from "#core/excerpt-image/format.ts";
import { usableExcerptWebpPixels } from "#core/excerpt-image/webp-pixels.ts";
import {
  excerptAssetIdentity,
  excerptSourceIdentities,
} from "#obsidian/excerpt-image/contract.ts";
import { refusedExcerpt } from "#obsidian/excerpt-image/note-excerpts.ts";
import { vaultExcerpt } from "#obsidian/excerpt-image/vault-image.ts";

const logged = withLogCategory("excerpt-materialize");

const usableExternalAsset = (bytes: Uint8Array) =>
  Effect.promise(async () => {
    const format = detectExcerptImageFormat(bytes);
    if (!format || !isExcerptPayload(format, bytes)) return false;
    if (format.format === "webp") return usableExcerptWebpPixels(bytes);
    return usableExcerptPng(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    );
  });

export class ExcerptAssetRefused extends Schema.TaggedError<
  ExcerptAssetRefused,
  { readonly brand: unique symbol }
>()("ExcerptAssetRefused", { message: Schema.String }) {}

const removeIgnoringAbsent = (path: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.remove(path)).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.void),
  );

type ClaimedDestination =
  | {
      readonly _tag: "Created";
      readonly remove: Effect.Effect<void, never, FileSystem.FileSystem>;
    }
  | { readonly _tag: "Reused" };

export type PublicationGate = (
  destination: string,
) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

export const makePublicationGate = Effect.gen(function* () {
  const locks = yield* RcMap.make({
    lookup: (_destination: string) => Semaphore.make(1),
  });
  const gate: PublicationGate = (destination) => (effect) =>
    Effect.scoped(
      Effect.flatMap(RcMap.get(locks, destination), (lock) =>
        lock.withPermits(1)(effect),
      ),
    );
  return gate;
});

export function excerptAssetIdentities(
  request: Pick<
    ExcerptRequest,
    "sourceScope" | "source" | "libraryID" | "attachmentKey"
  > & { annotation: { key: string } },
): string[] {
  const { attachmentKey, annotation } = request;
  return [
    excerptAssetIdentity(attachmentKey, annotation.key),
    ...excerptSourceIdentities(request.source).map((sourceIdentity) =>
      createHash("sha256")
        .update(
          JSON.stringify([
            request.sourceScope,
            sourceIdentity,
            request.libraryID,
            attachmentKey,
            annotation.key,
          ]),
        )
        .digest("hex"),
    ),
  ];
}

export interface MaterializeOptions<E> extends ExcerptPlace {
  gate: PublicationGate;
  request: ExcerptRequest;
  problem?: ZoteroFileProblem;
  preview?: { readerConnected: boolean };
  resolve: Effect.Effect<ExcerptOutcome, E>;
  valid?: Effect.Effect<boolean>;
}

const previewExcerpt = Effect.fnUntraced(
  function* (path: string) {
    const fs = yield* FileSystem.FileSystem;
    const destination = yield* (yield* VaultDisk).fullPath(path);
    const inspect = (target: string) =>
      fs
        .stat(target)
        .pipe(
          Effect.catchReason(
            "PlatformError",
            "NotFound",
            () => Effect.undefined,
          ),
        );
    const file = yield* inspect(destination);
    if (file && file.type !== "File") return refusedExcerpt("not-saved");
    let folder = dirname(destination);
    for (;;) {
      const parent = yield* inspect(folder);
      if (parent) {
        if (parent.type !== "Directory") return refusedExcerpt("not-saved");
        yield* fs.access(folder, { writable: true });
        return { kind: "planned", path } satisfies MaterializedExcerpt;
      }
      const next = dirname(folder);
      if (next === folder) return refusedExcerpt("not-saved");
      folder = next;
    }
  },
  Effect.orElseSucceed(() => refusedExcerpt("not-saved")),
);

export const materializeExcerpt = Effect.fnUntraced(function* <E>(
  options: MaterializeOptions<E>,
): Effect.fn.Return<
  MaterializedExcerpt,
  E,
  FileSystem.FileSystem | Vault | VaultDisk
> {
  const { request, problem, preview } = options;
  const vault = yield* Vault;
  const { existing, kept, pathOf, plannedPath } = yield* vaultExcerpt(
    request,
    options,
  );
  if (existing) return existing;
  if (problem) return kept ?? { kind: "refused", problem, path: plannedPath };
  if (preview?.readerConnected) return yield* previewExcerpt(plannedPath);
  const outcome = yield* options.resolve;
  if (outcome.kind === "unavailable")
    return {
      kind: "refused",
      problem: { reason: outcome.reader ? "reader-unavailable" : "not-drawn" },
      path: plannedPath,
    };
  if (!isExcerptImage(outcome)) {
    yield* Effect.logDebug("Excerpt payload does not match its format").pipe(
      Effect.annotateLogs({
        format: outcome.format.format,
        bytes: outcome.bytes.byteLength,
      }),
      logged,
    );
    return refusedExcerpt("not-drawn");
  }
  if (
    outcome.provenance !== "rendered" &&
    !(yield* usableExternalAsset(outcome.bytes))
  ) {
    yield* Effect.logDebug("Excerpt payload has no usable pixels").pipe(
      Effect.annotateLogs({
        provenance: outcome.provenance,
        format: outcome.format.format,
        bytes: outcome.bytes.byteLength,
      }),
      logged,
    );
    return refusedExcerpt("not-drawn");
  }
  const path = pathOf(outcome.format.extension);
  if (preview) return yield* previewExcerpt(path);
  const valid = options.valid ?? Effect.succeed(true);
  const assertCurrent = Effect.gen(function* () {
    if (!(yield* valid))
      return yield* ExcerptAssetRefused.make({
        message: "Excerpt insertion target is no longer current",
      });
  });
  const disk = yield* VaultDisk;
  const fs = yield* FileSystem.FileSystem;
  const cleanupFailed = (message: string) =>
    recover(
      (cause) =>
        Effect.logWarning(message).pipe(Effect.annotateLogs({ cause }), logged),
      Effect.void,
    );
  const publish = Effect.gen(function* () {
    yield* assertCurrent;
    const destination = yield* disk.fullPath(path);
    const claim = (temporary: string) =>
      Effect.acquireRelease(
        fs.link(temporary, destination).pipe(
          Effect.as<ClaimedDestination>({
            _tag: "Created",
            remove: removeIgnoringAbsent(destination).pipe(
              cleanupFailed("Excerpt rollback cleanup failed"),
            ),
          }),
          Effect.catchReason("PlatformError", "AlreadyExists", () =>
            Effect.succeed<ClaimedDestination>({ _tag: "Reused" }),
          ),
        ),
        (claimed, exit) =>
          Effect.gen(function* () {
            if (claimed._tag === "Reused" || !Exit.isFailure(exit)) return;
            // oxlint-disable-next-line zotlit-services/interrupt-predicate -- an interrupted publish rolls back its file even when the cause also holds a failure
            if (!Cause.hasInterrupts(exit.cause) && (yield* valid)) return;
            yield* claimed.remove;
          }),
      );
    const write = Effect.gen(function* () {
      const publication = yield* Effect.scope;
      yield* assertCurrent;
      yield* fs.makeDirectory(dirname(destination), { recursive: true });
      const temporary = join(
        dirname(destination),
        `.${basename(destination)}.${randomUUID()}.tmp`,
      );
      yield* Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          removeIgnoringAbsent(temporary).pipe(
            cleanupFailed("Excerpt temporary cleanup failed"),
          ),
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fs.open(temporary, { flag: "wx" });
            yield* file.writeAll(outcome.bytes);
            yield* file.sync;
          }),
        );
        yield* assertCurrent;
        yield* claim(temporary).pipe(Scope.provide(publication));
        yield* assertCurrent;
      }).pipe(Effect.scoped);
      yield* assertCurrent;
      yield* disk.reconcileFile(path);
      yield* assertCurrent;
      if (!(yield* vault.getFileByPath(path)))
        return yield* ExcerptAssetRefused.make({
          message: "Published excerpt is not registered in the vault",
        });
      const saved: MaterializedExcerpt = { kind: "saved", path };
      return saved;
    });
    return yield* options.gate(destination)(Effect.scoped(write));
  });
  return yield* publish.pipe(
    recover(
      (cause) =>
        Effect.logDebug("Excerpt materialization failed").pipe(
          Effect.annotateLogs({ cause }),
          logged,
        ),
      Effect.succeed(refusedExcerpt("not-saved")),
    ),
  );
});
