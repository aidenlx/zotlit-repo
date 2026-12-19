import { md5 } from "@noble/hashes/legacy.js";
import { Effect, Schema } from "effect";
import { Hex } from "effect/encoding";

import {
  exactRange,
  rangeRequest,
  rangeHeaders,
  insideFile,
} from "@zotlit/plugin-kernel/worker/byte-range.ts";
import { Md5 } from "@zotlit/zotero-api";

import type { PartId } from "./layout.ts";
import type {
  AttachmentFileAnswer,
  FileUnavailableReason,
  WholeSource,
} from "./source.ts";
import type {
  Invalidation,
  AttachmentStore,
  ByteRange,
  StoreFailed,
} from "./store.ts";

export { Md5 };

export interface FileIdentity {
  readonly md5: Md5;
  readonly size: number;
}

const Rejected = Schema.TaggedStruct("Rejected", {
  reason: Schema.Literals(["size", "digest", "md5", "range-end"]),
});
const Verified = Schema.TaggedStruct("Verified", {}).pipe(
  Schema.brand("VerifiedFile"),
);
export const FileCheck = Schema.Union([
  Verified,
  Rejected,
  Schema.TaggedStruct("Unknown", {}),
]);
export type FileCheck = typeof FileCheck.Type;
const VERIFIED = Verified.make({ _tag: "Verified" });
export const UNKNOWN = { _tag: "Unknown" } as const;
const rejected = (
  reason: typeof Rejected.Type.reason,
): typeof Rejected.Type => ({ _tag: "Rejected", reason });

interface NamedFile {
  readonly md5: Md5;
  readonly size: number | null;
}

export const checkDigest = (digest: Md5, named: Md5 | null) =>
  named === null ? UNKNOWN : digest === named ? VERIFIED : rejected("md5");

export const checkIdentity = (file: FileIdentity, expected: NamedFile) =>
  file.md5 !== expected.md5
    ? rejected("md5")
    : expected.size === null
      ? VERIFIED
      : checkSize(expected.size, file.size);

export const checkSize = (expected: number, actual: number) =>
  actual > 0 && actual === expected ? VERIFIED : rejected("size");

export const checkRange = (
  file: FileIdentity,
  offset: number,
  length: number,
) =>
  insideFile({ start: offset, end: offset + length }, file.size)
    ? VERIFIED
    : rejected("range-end");

export class SourceReadFailed extends Schema.TaggedError<
  SourceReadFailed,
  { readonly brand: unique symbol }
>()("SourceReadFailed", {
  reason: Schema.Literals([
    "offline",
    "refused",
    "gone",
    "changed",
    "unreadable",
    "failed",
    "stalled",
  ]),
  message: Schema.String,
  mismatch: Schema.optionalKey(Rejected.fields.reason),
}) {
  get rejection() {
    return this.mismatch && rejected(this.mismatch);
  }

  get digestMismatch() {
    return this.rejection !== undefined;
  }
}

export const requireVerified = (
  check: Exclude<FileCheck, typeof UNKNOWN>,
): Effect.Effect<void, SourceReadFailed> =>
  check._tag === "Verified"
    ? Effect.void
    : Effect.fail(
        SourceReadFailed.make({
          reason: "changed",
          mismatch: check.reason,
          message:
            check.reason === "range-end"
              ? "The PDF range does not match the requested interval."
              : check.reason === "size"
                ? "The PDF does not match its declared size."
                : "The PDF does not match its MD5.",
        }),
      );

export type VerifiedBytes<T extends Uint8Array | PartId = Uint8Array> = T & {
  readonly verifiedBytes: unique symbol;
};

export function fileDigest(file: FileIdentity) {
  const hash = md5.create();
  let length = 0;
  return {
    update(bytes: Uint8Array) {
      hash.update(bytes);
      length += bytes.byteLength;
    },
    finish() {
      const size = checkSize(file.size, length);
      if (size._tag === "Rejected") return size;
      return Hex.encode(hash.digest()) === file.md5
        ? VERIFIED
        : rejected("digest");
    },
  };
}

export function verifyBytes(file: FileIdentity, bytes: Uint8Array) {
  const digest = fileDigest(file);
  digest.update(bytes);
  return Effect.as(requireVerified(digest.finish()), bytes as VerifiedBytes);
}

export function reportCheck(
  listeners: ReadonlySet<Invalidation>,
  file: Pick<FileIdentity, "md5">,
  check: FileCheck,
) {
  if (check._tag !== "Verified")
    for (const notify of listeners) notify(file, check);
}

export function unknownInventory(
  store: Reporter,
  checks: ReadonlyMap<Md5, FileCheck>,
) {
  for (const [md5, check] of checks)
    if (check._tag === "Verified")
      reportCheck(store.invalidations, { md5 }, UNKNOWN);
}

/** A cache miss on a first open has no earlier availability to revoke. */
export function storedChecks(listeners: ReadonlySet<Invalidation>) {
  const available = new Set<Md5>();
  const record = (file: FileIdentity, check: FileCheck) => {
    if (check._tag === "Verified") available.add(file.md5);
    else if (available.delete(file.md5) || check._tag === "Rejected")
      reportCheck(listeners, file, check);
    return check;
  };
  return {
    record,
    unknown(md5: Md5) {
      if (available.delete(md5)) reportCheck(listeners, { md5 }, UNKNOWN);
    },
    forget: (md5: Md5) => available.delete(md5),
  };
}

export type VerifiedRange = Uint8Array & {
  readonly verifiedRange: unique symbol;
};

export function verifyRange(
  file: FileIdentity,
  range: ByteRange,
  bytes: Uint8Array,
) {
  const check = exactRange(range, file.size, bytes.byteLength)
    ? VERIFIED
    : rejected("range-end");
  return Effect.as(requireVerified(check), bytes as VerifiedRange);
}

export function fileRange(
  transport: "cloud" | "webdav",
  range: ByteRange | null,
  size: number,
) {
  const request = rangeRequest(
    transport,
    range ?? { start: 0, end: size },
    size,
  );
  return {
    header: request.header,
    check(response: Parameters<typeof rangeHeaders>[0]) {
      const answer = request.check(rangeHeaders(response));
      if (typeof answer !== "string" && (range !== null || answer.whole))
        return Effect.succeed(answer);
      const resized = answer === "changed" || response.status === 416;
      const answered = response.status === 200 || response.status === 206;
      return Effect.fail(
        SourceReadFailed.make({
          reason: transport === "webdav" && resized ? "changed" : "failed",
          message:
            transport === "webdav"
              ? "The WebDAV server answered another range than the one asked for"
              : `R2 answered ${response.status} with no matching range for ${request.header}.`,
          ...(resized || answered
            ? { mismatch: resized ? "size" : "range-end" }
            : {}),
        }),
      );
    },
  };
}

type Reporter = Pick<AttachmentStore["Service"], "invalidations" | "drop">;

export const reportFailure =
  (store: Reporter, file: FileIdentity) =>
  (error: SourceReadFailed | StoreFailed) => {
    const rejection =
      error._tag === "SourceReadFailed" ? error.rejection : undefined;
    const report = Effect.sync(() => {
      reportCheck(store.invalidations, file, rejection ?? UNKNOWN);
    });
    if (
      error._tag !== "SourceReadFailed" ||
      (!rejection && error.reason !== "changed")
    )
      return report;
    // A stale locator does not disprove a concurrent Keep of the requested file.
    return store
      .drop(
        file,
        rejection && rejection.reason !== "md5" ? "corrupt" : undefined,
      )
      .pipe(
        Effect.catch((failure) =>
          Effect.logWarning(
            "The attachment store could not finish removing a changed file",
          ).pipe(Effect.annotateLogs({ error: failure })),
        ),
        Effect.ensuring(report),
        Effect.uninterruptible,
      );
  };

export const locateFile = Effect.fnUntraced(function* <
  E,
  Reason extends FileUnavailableReason,
>(
  store: Reporter,
  locate: Effect.Effect<AttachmentFileAnswer<Reason>, E>,
  current: Effect.Effect<NamedFile | null>,
) {
  const result = yield* Effect.result(locate);
  const named = yield* current;
  if (result._tag === "Failure") {
    const error = result.failure;
    if (named)
      reportCheck(
        store.invalidations,
        named,
        Schema.is(SourceReadFailed)(error)
          ? (error.rejection ?? UNKNOWN)
          : UNKNOWN,
      );
    return yield* Effect.fail(error);
  }
  const answer = result.success;
  if (answer.kind === "unavailable") {
    if (named)
      reportCheck(
        store.invalidations,
        named,
        answer.reason.kind === "file-changed"
          ? rejected(answer.mismatch ?? "md5")
          : UNKNOWN,
      );
    return answer;
  }
  const check = named ? checkIdentity(answer.source, named) : UNKNOWN;
  if (check._tag === "Rejected") {
    reportCheck(store.invalidations, answer.source, check);
    return { kind: "unavailable", reason: { kind: "file-changed" } } as const;
  }
  return { ...answer, check };
});

export function stageDownload<E>(
  source: WholeSource,
  part: PartId,
  stage: (
    part: PartId,
    offset: number,
    bytes: Uint8Array,
  ) => Effect.Effect<void, E>,
): Effect.Effect<VerifiedBytes<PartId>, SourceReadFailed | E> {
  return Effect.suspend(() => {
    const digest = fileDigest(source);
    let offset = 0;
    return source
      .download<E | SourceReadFailed>((bytes) => {
        if (offset + bytes.byteLength > source.size)
          return requireVerified(rejected("size"));
        digest.update(bytes);
        const write = stage(part, offset, bytes);
        offset += bytes.byteLength;
        return write;
      })
      .pipe(
        Effect.flatMap(() => requireVerified(digest.finish())),
        Effect.as(part as VerifiedBytes<PartId>),
      );
  });
}

/** The bytes of a whole source in memory: for a file that its size allows to hold whole. */
export const collectWhole = (
  source: WholeSource,
): Effect.Effect<VerifiedBytes, SourceReadFailed> =>
  Effect.suspend(() => {
    const file = new Uint8Array(source.size);
    let at = 0;
    return source
      .download((bytes) =>
        Effect.suspend(() => {
          if (at + bytes.byteLength > file.length)
            return requireVerified(rejected("size"));
          file.set(bytes, at);
          at += bytes.byteLength;
          return Effect.void;
        }),
      )
      .pipe(Effect.flatMap(() => verifyBytes(source, file.subarray(0, at))));
  });
