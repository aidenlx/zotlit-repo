import type { Scope } from "effect";
import { Clock, Duration, Effect, Layer, Option, Semaphore } from "effect";
import type { HttpClientError } from "effect/http";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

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

const nextChunk = <T>(read: () => Promise<T>) =>
  Effect.tryPromise({
    try: read,
    catch: () =>
      SourceReadFailed.make({
        reason: "failed",
        message: "The body of an answer of R2 failed.",
      }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: STALL_AFTER,
      orElse: () => Effect.fail(stalled()),
    }),
  );

/** WebKit before Safari 26.4 gives a fetch body no byte stream (MDN browser-compat-data: `api.Response.body.readable_byte_stream`), so it has no BYOB reader. */
const byobReader = (body: ReadableStream<Uint8Array>) => {
  try {
    return body.getReader({ mode: "byob" });
  } catch {
    return null;
  }
};

const bodyBytes = Effect.fnUntraced(function* (
  body: ReadableStream<Uint8Array>,
  length: number,
): Effect.fn.Return<Uint8Array<ArrayBuffer>, SourceReadFailed> {
  const arrived = yield* BytesArrived;
  const byob = byobReader(body);
  if (byob !== null) {
    let buffer = new ArrayBuffer(length);
    let at = 0;
    while (at < length) {
      const view = new Uint8Array(buffer, at, length - at);
      const { done, value } = yield* nextChunk(() => byob.read(view));
      if (done || value === undefined) return yield* otherLength;
      buffer = value.buffer;
      at += value.byteLength;
      yield* arrived(value.byteLength);
    }
    const past = yield* nextChunk(() => byob.read(new Uint8Array(1)));
    if (!past.done) return yield* otherLength;
    return new Uint8Array(buffer);
  }
  const reader = body.getReader();
  const bytes = new Uint8Array(length);
  let at = 0;
  for (;;) {
    const { done, value } = yield* nextChunk(() => reader.read());
    if (done) break;
    if (at + value.byteLength > length) return yield* otherLength;
    bytes.set(value, at);
    at += value.byteLength;
    yield* arrived(value.byteLength);
  }
  if (at !== length) return yield* otherLength;
  return bytes;
});

export const openCloudFile = Effect.fnUntraced(function* (
  files: AccountFiles,
  key: string,
): Effect.fn.Return<
  AttachmentFileAnswer<CloudFileReason>,
  Effect.Error<ReturnType<AccountFiles["locate"]>>,
  HttpClient.HttpClient
> {
  const client = yield* HttpClient.HttpClient;
  const http = HttpClient.withScope(client);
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
    SourceReadFailed,
    Scope.Scope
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
    const body = Option.getOrUndefined(
      HttpClientResponse.toWeb(response),
    )?.body;
    if (!body) return yield* failed("failed", "R2 answered no body.");
    return yield* bodyBytes(body, end - offset + 1);
  }, Effect.scoped);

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
