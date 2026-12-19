import { md5 } from "@noble/hashes/legacy.js";
import { Effect, Equal, Schema } from "effect";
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
export const InvalidCheck = Schema.Union([
  Rejected,
  Schema.TaggedStruct("Unknown", {}),
  Schema.TaggedStruct("Superseded", {}),
]);
export type InvalidCheck = typeof InvalidCheck.Type;
export const FileCheck = Schema.Union([Verified, InvalidCheck]);
export type FileCheck = typeof FileCheck.Type;
const VERIFIED = Verified.make({ _tag: "Verified" });
export const SUPERSEDED = { _tag: "Superseded" } as const;
export const UNKNOWN = { _tag: "Unknown" } as const;
const rejected = (
  reason: typeof Rejected.Type.reason,
): typeof Rejected.Type => ({ _tag: "Rejected", reason });

export interface NamedFile {
  readonly md5: Md5;
  readonly size: number | null;
}

export function checkIdentity(file: FileIdentity, expected: NamedFile) {
  if (file.md5 !== expected.md5) return rejected("md5");
  return expected.size === null
    ? VERIFIED
    : checkSize(expected.size, file.size);
}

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
  check: typeof VERIFIED | typeof Rejected.Type,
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

export const FileStatus = Schema.Struct({
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  check: FileCheck,
});
export type FileStatus = typeof FileStatus.Type;
type Statuses = ReadonlyMap<Md5, FileStatus>;

export function reportCheck(
  listeners: ReadonlySet<Invalidation>,
  file: FileIdentity,
  check: InvalidCheck,
) {
  for (const notify of listeners) notify(file, check);
}

export function storedChecks(
  listeners: ReadonlySet<Invalidation>,
  current: () => Statuses,
  save: (statuses: Statuses) => Effect.Effect<void, StoreFailed>,
) {
  const record = Effect.fnUntraced(function* (
    file: FileIdentity,
    check: FileCheck,
  ) {
    const statuses = current();
    const previous = statuses.get(file.md5);
    const same = previous?.size === file.size;
    if (check._tag !== "Verified") {
      if (
        check._tag === "Unknown" &&
        (!same || previous.check._tag !== "Verified")
      )
        return check;
      reportCheck(listeners, file, check);
      if (!same) return check;
    }
    if (!same || !Equal.equals(previous.check, check))
      yield* save(new Map(statuses).set(file.md5, { size: file.size, check }));
    return check;
  });
  return {
    record,
    open({ md5, size }: FileIdentity): Statuses {
      const statuses = current();
      const previous = statuses.get(md5);
      if (previous?.size === size) return statuses;
      if (previous)
        reportCheck(listeners, { md5, size: previous.size }, SUPERSEDED);
      return new Map(statuses).set(md5, { size, check: UNKNOWN });
    },
    invalidate(file: NamedFile, check: InvalidCheck) {
      const size = file.size ?? current().get(file.md5)?.size;
      return size === undefined
        ? Effect.void
        : Effect.asVoid(record({ md5: file.md5, size }, check));
    },
    forget(md5: Md5) {
      const statuses = new Map(current());
      return statuses.delete(md5) ? save(statuses) : Effect.void;
    },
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

type Reporter = Pick<
  AttachmentStore["Service"],
  "invalidations" | "invalidate" | "drop"
>;

export const invalidateFile = (
  store: Reporter,
  file: NamedFile,
  check: InvalidCheck,
) =>
  store.invalidate(file, check).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        if (file.size !== null && check._tag !== "Unknown")
          reportCheck(
            store.invalidations,
            { md5: file.md5, size: file.size },
            check,
          );
      }),
    ),
  );

export const compareStored = (
  store: Reporter,
  file: FileIdentity,
  named: NamedFile | null,
) => {
  const check = named ? checkIdentity(file, named) : UNKNOWN;
  return check._tag === "Verified"
    ? Effect.succeed(true)
    : Effect.as(
        invalidateFile(store, file, named ? SUPERSEDED : UNKNOWN),
        false,
      );
};

export const reportFailure =
  (store: Reporter, file: FileIdentity) =>
  (error: SourceReadFailed | StoreFailed) => {
    const rejection =
      error._tag === "SourceReadFailed" ? error.rejection : undefined;
    const report = invalidateFile(store, file, rejection ?? UNKNOWN);
    if (
      error._tag !== "SourceReadFailed" ||
      (!rejection && error.reason !== "changed")
    )
      return report;
    const bytesRejected = rejection && rejection.reason !== "md5";
    return store.drop(file, bytesRejected ? "corrupt" : undefined).pipe(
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
      yield* invalidateFile(
        store,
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
      yield* invalidateFile(
        store,
        named,
        answer.reason.kind === "file-changed"
          ? rejected(answer.mismatch ?? "md5")
          : UNKNOWN,
      );
    return answer;
  }
  const check = named ? checkIdentity(answer.source, named) : UNKNOWN;
  if (check._tag === "Rejected") {
    yield* invalidateFile(store, answer.source, check);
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
