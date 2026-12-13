import { Clock, Duration, Effect, Layer, Semaphore, Stream } from "effect";
import type { HttpClientError } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type {
  AttachmentFileAnswer,
  RangedSource,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  BytesArrived,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";

import type { AccountFiles, CloudFileReason, LocatedFile } from "./files.ts";

export const layerFileHttpClient = Layer.provide(FetchHttpClient.layer, [
  Layer.succeed(FetchHttpClient.RequestInit, {
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
  }),
  Layer.succeed(HttpClient.TracerPropagationEnabled, false),
]);

const failed = (reason: SourceReadFailed["reason"], message: string) =>
  Effect.fail(SourceReadFailed.make({ reason, message }));

const RENEW = "renew";

/**
 * How long a read of R2 waits for its answer or for its next byte before it
 * ends as `stalled`: above the 6 s that a first connection through a VPN took
 * on a Pixel 7a, and above 25 s, so that a link that sends a byte each 25 s
 * keeps loading.
 */
const STALL_AFTER = Duration.seconds(30);

const stalled = () =>
  SourceReadFailed.make({
    reason: "stalled",
    message: `R2 sent no byte for ${Duration.format(STALL_AFTER)}.`,
  });

const RENEWAL_REFUSED: Record<
  CloudFileReason["kind"],
  SourceReadFailed["reason"]
> = {
  offline: "offline",
  "not-in-source": "gone",
  "several-files": "changed",
  "plan-required": "refused",
};

const otherLength = failed("failed", "R2 answered another number of bytes.");

const readFailure = ({ reason }: HttpClientError.HttpClientError) =>
  SourceReadFailed.make({
    reason: reason._tag === "TransportError" ? "offline" : "failed",
    message: `The read of R2 failed: ${reason._tag}`,
  });

export const openCloudFile = Effect.fnUntraced(function* (
  files: AccountFiles,
  key: string,
): Effect.fn.Return<
  AttachmentFileAnswer<CloudFileReason>,
  Effect.Error<ReturnType<AccountFiles["locate"]>>,
  HttpClient.HttpClient
> {
  const http = yield* HttpClient.HttpClient;
  const location = yield* files.locate(key);
  if (location.kind === "unavailable") return location;
  const { md5, size } = location.file;
  let current: LocatedFile = location.file;
  const lock = yield* Semaphore.make(1);

  const renew = (stale: LocatedFile) =>
    Semaphore.withPermit(lock)(
      Effect.gen(function* () {
        if (current !== stale) return current;
        const next = yield* files
          .locate(key)
          .pipe(
            Effect.catch((error) =>
              failed(
                "failed",
                `ZotLit Cloud gave no new address: ${error._tag}`,
              ),
            ),
          );
        if (next.kind === "unavailable")
          return yield* failed(
            RENEWAL_REFUSED[next.reason.kind],
            `ZotLit Cloud gave no new address: ${next.reason.kind}`,
          );
        if (next.file.md5 !== md5 || next.file.size !== size)
          return yield* failed("changed", "The file changed in ZotLit Cloud.");
        current = next.file;
        yield* Effect.logDebug("Renewed the address of a ZotLit Cloud file");
        return current;
      }).pipe(
        Effect.tapError((error) =>
          Effect.logDebug(
            "Could not renew the address of a ZotLit Cloud file",
          ).pipe(Effect.annotateLogs({ reason: error.reason })),
        ),
        Effect.annotateLogs({ key, md5 }),
        withLogCategory("account"),
      ),
    );

  const fresh = Effect.flatMap(Clock.currentTimeMillis, (now) =>
    now < current.expiresAt ? Effect.succeed(current) : renew(current),
  );

  const fetchRange = Effect.fnUntraced(function* (
    address: LocatedFile,
    offset: number,
    length: number,
  ): Effect.fn.Return<
    Uint8Array<ArrayBuffer> | typeof RENEW,
    SourceReadFailed
  > {
    const response = yield* http
      .execute(
        HttpClientRequest.get(address.url).pipe(
          HttpClientRequest.setHeader(
            "range",
            `bytes=${offset}-${offset + length - 1}`,
          ),
        ),
      )
      .pipe(
        Effect.mapError((error) => readFailure(error)),
        Effect.timeoutOrElse({
          duration: STALL_AFTER,
          orElse: () => Effect.fail(stalled()),
        }),
      );
    if (response.status === 403 || response.status === 404) return RENEW;
    if (response.status !== 206)
      return yield* failed("failed", `R2 answered ${response.status}.`);
    const end = Math.min(offset + length, size) - 1;
    const contentRange = response.headers["content-range"];
    if (contentRange !== `bytes ${offset}-${end}/${size}`)
      return yield* failed(
        "failed",
        `R2 answered ${response.status} "${contentRange}" to bytes=${offset}-${end}.`,
      );
    const bytes = new Uint8Array(end - offset + 1);
    const arrived = yield* BytesArrived;
    let at = 0;
    yield* response.stream.pipe(
      Stream.mapError((error) => readFailure(error)),
      Stream.timeoutOrElse({
        duration: STALL_AFTER,
        orElse: () => Stream.fail(stalled()),
      }),
      Stream.runForEach((chunk) => {
        if (at + chunk.byteLength > bytes.byteLength) return otherLength;
        bytes.set(chunk, at);
        at += chunk.byteLength;
        return arrived(chunk.byteLength);
      }),
    );
    if (at !== bytes.byteLength) return yield* otherLength;
    return bytes;
  });

  const source: RangedSource = {
    kind: "ranged",
    md5,
    size,
    read: (offset, length) =>
      Effect.gen(function* () {
        const address = yield* fresh;
        const bytes = yield* fetchRange(address, offset, length);
        if (bytes !== RENEW) return bytes;
        const renewed = yield* renew(address);
        const again = yield* fetchRange(renewed, offset, length);
        if (again !== RENEW) return again;
        return yield* failed("refused", "R2 refused a new address.");
      }),
  };
  return { kind: "file", source, name: location.file.name };
});

/**
 * The ranged source of the file that ZotLit Cloud holds for `key` now, or the
 * reason that a read of it fails: the network of a file the store already
 * names, asked for only when a read needs it.
 */
export const cloudSource = (
  files: AccountFiles,
  key: string,
): Effect.Effect<RangedSource, SourceReadFailed, HttpClient.HttpClient> =>
  openCloudFile(files, key).pipe(
    Effect.catch((error) =>
      failed("failed", `ZotLit Cloud gave no address: ${error._tag}`),
    ),
    Effect.flatMap((answer) =>
      answer.kind === "unavailable"
        ? failed(
            RENEWAL_REFUSED[answer.reason.kind],
            `ZotLit Cloud gave no address: ${answer.reason.kind}`,
          )
        : answer.source.kind === "ranged"
          ? Effect.succeed(answer.source)
          : failed("failed", "ZotLit Cloud gave no ranged source."),
    ),
  );
