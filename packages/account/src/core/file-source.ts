import type { Scope } from "effect";
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Semaphore,
} from "effect";
import type { HttpClientError } from "effect/http";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { RangeBody } from "@zotlit/plugin-kernel/worker/byte-range.ts";
import {
  rangeHeaders,
  rangeRequest,
} from "@zotlit/plugin-kernel/worker/byte-range.ts";
import { viewDigest } from "@zotlit/plugin-services/core/attachment-file/view-digest.ts";
import type {
  AttachmentFileAnswer,
  RangedSource,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  BytesHeld,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";

import type { AccountFiles, CloudFileReason, LocatedFile } from "./files.ts";

export const layerFileHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    HttpClient.transformResponse(
      client,
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
      }),
    ),
  ),
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false)),
);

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

const changedObject = failed(
  "changed",
  "R2 answered a range from another object.",
);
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

const SCRATCH_BYTES = 64 * 1024;

interface Part {
  readonly offset: number;
  readonly length: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
  filled: number;
  etag: string | null;
}

/**
 * A body that fails keeps the buffer of its pending BYOB read (WHATWG
 * Streams), so reads go into a scratch buffer and never into the bytes of a
 * part. WebKit before Safari 26.4 gives a fetch body no byte stream (MDN
 * browser-compat-data: `api.Response.body.readable_byte_stream`), so it has
 * no BYOB reader.
 */
const chunksOf = (body: ReadableStream<Uint8Array>, room: () => number) => {
  let byob: ReadableStreamBYOBReader;
  try {
    byob = body.getReader({ mode: "byob" });
  } catch {
    const reader = body.getReader();
    return () => reader.read();
  }
  let scratch = new ArrayBuffer(SCRATCH_BYTES);
  return async () => {
    const chunk = await byob.read(
      new Uint8Array(scratch, 0, Math.min(SCRATCH_BYTES, room())),
    );
    if (chunk.value !== undefined) scratch = chunk.value.buffer;
    return chunk;
  };
};

const bodyInto = Effect.fnUntraced(function* (
  body: ReadableStream<Uint8Array>,
  part: Part,
  answer: RangeBody,
): Effect.fn.Return<void, SourceReadFailed> {
  const held = yield* BytesHeld;
  const { bytes } = part;
  const initial = part.filled;
  // A BYOB read needs room for one byte even when only EOF is valid.
  const next = chunksOf(body, () =>
    Math.max(1, bytes.byteLength - part.filled),
  );
  while (true) {
    const { done, value } = yield* nextChunk(next);
    if (done) {
      if (!answer.accepts(part.filled - initial)) return yield* otherLength;
      return;
    }
    const take = answer.take(part.filled - initial, value.byteLength);
    if (take === null) {
      part.filled = 0;
      return yield* otherLength;
    }
    bytes.set(value.subarray(0, take), part.filled);
    part.filled += take;
    yield* held(part.filled);
  }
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

  let version: string | null | undefined;
  const parts = new Map<string, Part>();

  const fetchRange = Effect.fnUntraced(function* (
    address: LocatedFile,
    part: Part,
  ): Effect.fn.Return<
    Uint8Array<ArrayBuffer> | typeof RENEW,
    SourceReadFailed,
    Scope.Scope
  > {
    const { offset, length } = part;
    const from = offset + part.filled;
    const request = rangeRequest(
      "cloud",
      { start: from, end: offset + length },
      size,
    );
    const response = yield* http
      .execute(
        HttpClientRequest.get(address.url).pipe(
          HttpClientRequest.setHeader("range", request.header),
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
    const answer = request.check(rangeHeaders(response));
    if (typeof answer === "string")
      return yield* failed(
        "failed",
        `R2 answered ${response.status} with no matching range for ${request.header}.`,
      );
    const etag = response.headers["etag"] ?? null;
    const otherVersion = () => version !== undefined && etag !== version;
    if (otherVersion()) {
      part.filled = 0;
      return yield* changedObject;
    }
    if (etag !== null) version = etag;
    part.etag = etag;
    const body = Option.getOrUndefined(
      HttpClientResponse.toWeb(response),
    )?.body;
    if (!body) return yield* failed("failed", "R2 answered no body.");
    yield* bodyInto(body, part, answer);
    if (otherVersion()) return yield* changedObject;
    version = etag;
    return part.bytes;
  }, Effect.scoped);

  const keep = Effect.fnUntraced(function* (key: string, part: Part) {
    if (
      part.filled > 0 &&
      part.filled < part.bytes.byteLength &&
      part.etag !== null &&
      (parts.get(key)?.filled ?? 0) < part.filled
    )
      parts.set(key, part);
    else {
      const held = yield* BytesHeld;
      yield* held(0);
    }
  });

  const digest = viewDigest(location.file);
  const source: RangedSource = {
    kind: "ranged",
    md5,
    size,
    read: (offset, length, digestOwner) =>
      Effect.suspend(() => {
        const key = `${offset}+${length}`;
        const part = parts.get(key) ?? {
          offset,
          length,
          bytes: new Uint8Array(Math.max(0, Math.min(length, size - offset))),
          filled: 0,
          etag: null,
        };
        parts.delete(key);
        return Effect.gen(function* () {
          const address = yield* fresh;
          const bytes = yield* fetchRange(address, part);
          if (bytes !== RENEW) return bytes;
          const renewed = yield* renew(address);
          const again = yield* fetchRange(renewed, part);
          if (again !== RENEW) return again;
          return yield* failed("refused", "R2 refused a new address.");
        }).pipe(
          Effect.flatMap((bytes) => {
            if (offset === 0 && bytes.byteLength === size)
              return digest.whole(bytes);
            return digestOwner === "assembly"
              ? Effect.succeed(bytes)
              : digest.part(offset, bytes);
          }),
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (error.reason !== "changed") return;
              digest.reset();
              parts.clear();
              version = undefined;
              part.filled = 0;
            }),
          ),
          Effect.onExit((exit) =>
            Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
              ? keep(key, part)
              : Effect.void,
          ),
        );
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
