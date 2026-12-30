import type {
  WholeDownload,
  WholeSource,
} from "#worker/attachment-file/source.ts";
import type { ByteRange } from "#worker/attachment-file/store.ts";
import { md5 } from "@noble/hashes/legacy.js";
import { Effect, Fiber, Redacted, Result, Schema } from "effect";
import { Base64, Hex } from "effect/encoding";
import type { HttpClientError, HttpClientResponse } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { storageOrigins } from "@zotlit/cloud-contract/lines";
import { regex } from "@zotlit/config/regex";

import type { SourceReason } from "./file-sync.ts";
import type { ZipPlan } from "./webdav-zip.ts";
import { entryReader, zipPlanOf } from "./webdav-zip.ts";
import { WHOLE_FILE_LIMIT } from "./zotero-storage.ts";

import {
  Md5,
  SourceReadFailed,
  WHOLE_PIECE_BYTES,
} from "#worker/attachment-file/source.ts";

/**
 * The most bytes that one request for a part of a ZIP asks for. A phone
 * holds a whole answer in memory, about five times over on Android, and
 * `requestUrl` ended the app above 32 MiB on a Pixel 7a; a request costs about
 * 0.5 s before its first byte on both phones. 4 MiB keeps one answer at an
 * eighth of that limit and spends that wait on twice the bytes of 2 MiB.
 */
export const WEBDAV_RANGE_BYTES = 4 * 1024 * 1024;

/**
 * The `zotero/` folder of the user's WebDAV address, where Zotero writes
 * `<KEY>.prop` and `<KEY>.zip`: an absolute `http:` or `https:` address
 * with no user, password, query or fragment, that ends in one `zotero/`.
 */
export type WebDavRoot = string & { readonly WebDavRoot: unique symbol };

export type WebDavAddress =
  | {
      readonly kind: "root";
      readonly root: WebDavRoot;
      readonly clearText: boolean;
    }
  | {
      readonly kind:
        | "empty"
        | "not-absolute"
        | "credentials"
        | "malformed"
        | "zotlit-cloud-storage";
    };

export interface WebDavAccess {
  readonly root: WebDavRoot;
  readonly user: Redacted.Redacted<string>;
  readonly password: Redacted.Redacted<string>;
}

export type WebDavSetting = "address" | "user" | "password";

export interface PropFile {
  readonly md5: Md5 | null;
  readonly mtime: number;
}

export interface WebDavAttachment {
  readonly key: string;
  readonly linkMode: number | null;
  readonly file: { readonly md5: Md5; readonly size: number | null } | null;
  readonly name: string;
}

export type WebDavReason = Extract<
  SourceReason,
  {
    readonly kind:
      | "not-in-source"
      | "several-files"
      | "over-size-limit"
      | "offline"
      | "webdav-refused"
      | "webdav-digest"
      | "no-range"
      | "unreadable-zip"
      | "file-changed";
  }
>;

export type WebDavAnswer =
  | {
      readonly kind: "file";
      readonly source: WholeSource;
      readonly name: string;
    }
  | { readonly kind: "unavailable"; readonly reason: WebDavReason };

export interface WebDav {
  /**
   * The whole source of the attachment's file on the user's WebDAV server,
   * or why there is none. It reads `<KEY>.prop`, the size of `<KEY>.zip`
   * and the end of the ZIP, and plans the read of its entry; its download
   * reads the entry in ranges and hands the file on in order.
   */
  locate(
    access: WebDavAccess,
    attachment: WebDavAttachment,
  ): Effect.Effect<WebDavAnswer, SourceReadFailed>;
}

export const WEBDAV_FILE_LIMIT = 1_000_000_000;

/**
 * The most compressed bytes that the inflater gets at once. DEFLATE makes at
 * most 1,032 bytes of one, so an entry that inflates past its stated size
 * holds at most 66 MB before the read stops it.
 */
export const INFLATE_STEP_BYTES = 64 * 1024;

/** The bytes of `.prop` that the source asks for; Zotero writes about 100. */
const PROP_BYTES = 4096;

/** Zotero's link modes of a synced file: an imported file or URL. */
const SYNCED_LINK_MODES: ReadonlySet<number> = new Set([0, 1]);

const ITEM_KEY = /^[\dA-Z]{8}$/u;

const MTIME = regex("<mtime>\\s*(\\d{1,13})\\s*</mtime>", "u");
const SECONDS = regex("^\\s*(\\d{1,10})\\s*$", "u");
const HASH = regex("<hash>\\s*([\\da-fA-F]{32})\\s*</hash>", "u");
const RANGE_TOTAL = regex("/(\\d+)$", "u");
const PROP_RANGE = regex("^bytes 0-(\\d+)/(\\d+)$", "u");

type Bytes = Uint8Array<ArrayBuffer>;

const CLOUD_STORAGE_ORIGINS: ReadonlySet<string> = new Set(
  Object.values(storageOrigins),
);

/** Zotero adds `zotero/` to the WebDAV URL that its user enters. */
export function webDavAddressOf(entered: string): WebDavAddress {
  const text = entered.trim();
  if (text === "") return { kind: "empty" };
  const url = URL.parse(text);
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:"))
    return { kind: "not-absolute" };
  if (url.username !== "" || url.password !== "")
    return { kind: "credentials" };
  if (url.hostname === "" || url.search !== "" || url.hash !== "")
    return { kind: "malformed" };
  if (CLOUD_STORAGE_ORIGINS.has(url.origin))
    return { kind: "zotlit-cloud-storage" };
  const path = url.pathname.replace(/\/+$/u, "");
  const folder = path.endsWith("/zotero") ? path : `${path}/zotero`;
  return {
    kind: "root",
    root: `${url.origin}${folder}/` as WebDavRoot,
    clearText: url.protocol === "http:",
  };
}

const isMd5 = Schema.is(Md5);

/**
 * What `.prop` says, as Zotero reads it: the mtime and md5 of its XML, or
 * the Unix seconds of an old `.prop` that holds a number alone.
 */
export function propOf(text: string): PropFile | null {
  const mtime = MTIME.exec(text)?.[1];
  if (mtime === undefined) {
    const seconds = SECONDS.exec(text)?.[1];
    return seconds === undefined
      ? null
      : { md5: null, mtime: Number(seconds) * 1000 };
  }
  const hash = HASH.exec(text)?.[1]?.toLowerCase();
  return {
    md5: hash !== undefined && isMd5(hash) ? hash : null,
    mtime: Number(mtime),
  };
}

const failed = (reason: SourceReadFailed["reason"], message: string) =>
  SourceReadFailed.make({ reason, message });

const basicOf = ({ user, password }: WebDavAccess) =>
  Redacted.make(
    `Basic ${Base64.encode(`${Redacted.value(user)}:${Redacted.value(password)}`)}`,
  );

/**
 * Why a request got no answer, told by its kind alone: its request names the
 * address. A certificate that the device does not trust is no answer too.
 */
const unreached = (
  error: HttpClientError.HttpClientError,
  what: string,
): WebDavReason | SourceReadFailed =>
  error.reason._tag === "TransportError"
    ? { kind: "offline" }
    : failed("failed", `${what} failed: ${error.reason._tag}`);

const refusedBy = (
  response: HttpClientResponse.HttpClientResponse,
): WebDavReason => {
  const challenge = response.headers["www-authenticate"] ?? "";
  return response.status === 401 &&
    /\bdigest\b/iu.test(challenge) &&
    !/\bbasic\b/iu.test(challenge)
    ? { kind: "webdav-digest" }
    : { kind: "webdav-refused" };
};

const asReadFailure = (reason: WebDavReason): SourceReadFailed => {
  switch (reason.kind) {
    case "offline":
      return failed("offline", "The WebDAV server could not be reached");
    case "not-in-source":
      return failed("gone", "The ZIP is gone from the WebDAV server");
    case "webdav-refused":
    case "webdav-digest":
      return failed("refused", "The WebDAV server refused the user");
    default:
      return failed("failed", `The read of the ZIP met ${reason.kind}`);
  }
};

const isReason = (
  told: WebDavReason | SourceReadFailed,
): told is WebDavReason => !("_tag" in told);

/**
 * The server showed that it answers `Range`: it answered the ranged GET of
 * `.prop` with a 206 whose `Content-Range` names the bytes it sent, from
 * the start. `.prop` is a few hundred bytes, so a server that sends it whole
 * costs nothing; a header that only claims `Range` is no proof, because a
 * whole answer to a ranged GET of a large ZIP ends the app. The ZIP is taken
 * to be served as `.prop` is, as Zotero writes both into one folder.
 */
function answersRange(
  response: HttpClientResponse.HttpClientResponse,
  bytes: number,
): boolean {
  if (response.status !== 206) return false;
  const told = PROP_RANGE.exec(response.headers["content-range"]?.trim() ?? "");
  if (told === null) return false;
  const end = Number(told[1]);
  const total = Number(told[2]);
  return (
    Number.isSafeInteger(total) &&
    end === bytes - 1 &&
    end === Math.min(PROP_BYTES, total) - 1
  );
}

export function stepsOf(range: ByteRange, step: number): readonly ByteRange[] {
  const steps: ByteRange[] = [];
  for (let start = range.start; start < range.end; start += step)
    steps.push({ start, end: Math.min(range.end, start + step) });
  return steps;
}

function outputOf<E>(
  size: number,
  expected: Md5,
  write: (bytes: Uint8Array) => Effect.Effect<void, E>,
) {
  const hash = md5.create();
  let total = 0;
  let written = 0;
  let piece = new Uint8Array(Math.min(WHOLE_PIECE_BYTES, size));
  let filled = 0;
  const push = (chunk: Uint8Array): Effect.Effect<void, SourceReadFailed | E> =>
    Effect.gen(function* () {
      if (total + chunk.byteLength > size)
        return yield* failed(
          "unreadable",
          "The entry holds more bytes than its directory states",
        );
      total += chunk.byteLength;
      hash.update(chunk);
      let at = 0;
      while (at < chunk.byteLength) {
        if (filled === piece.byteLength) {
          yield* write(piece);
          written += piece.byteLength;
          piece = new Uint8Array(Math.min(WHOLE_PIECE_BYTES, size - written));
          filled = 0;
        }
        const count = Math.min(
          piece.byteLength - filled,
          chunk.byteLength - at,
        );
        piece.set(chunk.subarray(at, at + count), filled);
        filled += count;
        at += count;
      }
    });
  const end: Effect.Effect<void, SourceReadFailed | E> = Effect.gen(
    function* () {
      if (total !== size)
        return yield* failed(
          "unreadable",
          "The entry holds fewer bytes than its directory states",
        );
      if (Hex.encode(hash.digest()) !== expected)
        return yield* failed(
          "changed",
          "The file on the WebDAV server is not the file that the library names",
        );
      if (filled > 0) yield* write(piece);
    },
  );
  return { push, end };
}

const inflaterOf = Effect.fnUntraced(function* <E>(
  onOutput: (chunk: Uint8Array) => Effect.Effect<void, SourceReadFailed | E>,
) {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const broken = () =>
    failed("unreadable", "The DEFLATE data of the entry is broken");
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => Promise.allSettled([writer.abort(), reader.cancel()])),
  );
  const drained = yield* Effect.forkScoped(
    Effect.gen(function* () {
      for (;;) {
        const next = yield* Effect.tryPromise({
          try: () => reader.read(),
          catch: broken,
        });
        if (next.done) return;
        yield* onOutput(next.value);
      }
    }).pipe(
      Effect.tapError(() =>
        Effect.promise(() => reader.cancel().catch(() => undefined)),
      ),
    ),
  );
  const settle = (step: () => Promise<void>) =>
    Effect.tryPromise({ try: step, catch: broken }).pipe(
      Effect.catch(() =>
        Effect.andThen(Fiber.join(drained), Effect.fail(broken())),
      ),
    );
  return {
    write: (bytes: Bytes) => settle(() => writer.write(bytes)),
    end: Effect.andThen(
      settle(() => writer.close()),
      Fiber.join(drained),
    ),
  };
});

interface ZipFile {
  readonly url: string;
  readonly auth: Redacted.Redacted<string>;
  readonly size: number;
}

type Got =
  | { readonly kind: "bytes"; readonly bytes: Bytes }
  | { readonly kind: "reason"; readonly reason: WebDavReason };

export function makeWebDav(
  files: HttpClient.HttpClient,
  rangeBytes: number = WEBDAV_RANGE_BYTES,
): WebDav {
  const send = (request: HttpClientRequest.HttpClientRequest) =>
    files.execute(request).pipe(
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "follow",
      }),
    );

  const ask = (
    method: "GET" | "HEAD",
    url: string,
    { auth, range }: { auth: Redacted.Redacted<string>; range?: string },
  ) =>
    HttpClientRequest.make(method)(url, {
      headers: {
        authorization: Redacted.value(auth),
        ...(range === undefined ? {} : { range }),
      },
    });

  const bodyOf = (response: HttpClientResponse.HttpClientResponse) =>
    response.arrayBuffer.pipe(
      Effect.mapBoth({
        onFailure: () => failed("offline", "The answer stopped"),
        onSuccess: (buffer): Bytes => new Uint8Array(buffer),
      }),
    );

  const getPart = Effect.fnUntraced(function* (
    zip: ZipFile,
    range: ByteRange | null,
  ): Effect.fn.Return<Got, SourceReadFailed> {
    const { url, auth, size } = zip;
    const sent = yield* Effect.result(
      send(
        ask("GET", url, {
          auth,
          ...(range !== null && {
            range: `bytes=${range.start}-${range.end - 1}`,
          }),
        }),
      ),
    );
    if (Result.isFailure(sent)) {
      const told = unreached(sent.failure, "A read of the ZIP");
      return isReason(told) ? { kind: "reason", reason: told } : yield* told;
    }
    const response = sent.success;
    switch (response.status) {
      case 206: {
        const told = response.headers["content-range"]?.trim() ?? "";
        if (
          range === null ||
          told !== `bytes ${range.start}-${range.end - 1}/${size}`
        ) {
          const total = RANGE_TOTAL.exec(told)?.[1];
          return yield* failed(
            total !== undefined && Number(total) !== size
              ? "changed"
              : "failed",
            "The WebDAV server answered another range than the one asked for",
          );
        }
        const bytes = yield* bodyOf(response);
        const count = response.headers["content-length"];
        if (
          bytes.byteLength !== range.end - range.start ||
          (count !== undefined && count !== String(bytes.byteLength))
        )
          return yield* failed(
            "failed",
            "The WebDAV server sent another length than its range",
          );
        return { kind: "bytes", bytes };
      }
      case 200: {
        if (range !== null || response.headers["content-range"] !== undefined)
          return yield* failed(
            "failed",
            "The WebDAV server did not answer the requested range",
          );
        const bytes = yield* bodyOf(response);
        if (bytes.byteLength !== size)
          return yield* failed(
            "changed",
            "The ZIP on the WebDAV server changed during the read",
          );
        return { kind: "bytes", bytes };
      }
      case 401:
      case 403:
        return { kind: "reason", reason: refusedBy(response) };
      case 404:
        return { kind: "reason", reason: { kind: "not-in-source" } };
      case 416:
        return yield* failed(
          "changed",
          "The ZIP on the WebDAV server is shorter than its size",
        );
      default:
        return yield* failed(
          "failed",
          `The WebDAV server answered ${response.status} to a read of the ZIP`,
        );
    }
  });

  const fetchPart = (zip: ZipFile, range: ByteRange) =>
    Effect.flatMap(getPart(zip, range), (got) =>
      got.kind === "reason"
        ? Effect.fail(asReadFailure(got.reason))
        : Effect.succeed(got.bytes),
    );

  const downloadOf =
    ({
      zip,
      plan,
      held,
      expected,
    }: {
      readonly zip: ZipFile;
      readonly plan: ZipPlan;
      readonly held: { readonly start: number; readonly bytes: Bytes };
      readonly expected: Md5;
    }): WholeDownload =>
    (write) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { entry, span } = plan;
          const data = entryReader(plan);
          const out = outputOf(entry.size, expected, write);
          const inflater =
            entry.method === "deflate" ? yield* inflaterOf(out.push) : null;
          const feed = Effect.fnUntraced(function* (bytes: Bytes) {
            const found = data(bytes);
            if (!(found instanceof Uint8Array))
              return yield* failed(
                "unreadable",
                `The local header of the entry is not its own: ${found.kind}`,
              );
            if (inflater === null) return yield* out.push(found);
            for (const step of stepsOf(
              { start: 0, end: found.byteLength },
              INFLATE_STEP_BYTES,
            ))
              yield* inflater.write(found.subarray(step.start, step.end));
          });
          const fetched = stepsOf(
            { start: span.start, end: Math.min(span.end, held.start) },
            rangeBytes,
          );
          const fetchOf = (range: ByteRange) =>
            Effect.forkScoped(fetchPart(zip, range));
          let next =
            fetched[0] === undefined ? null : yield* fetchOf(fetched[0]);
          for (let i = 0; next !== null; i += 1) {
            const bytes = yield* Fiber.join(next);
            const ahead = fetched[i + 1];
            next = ahead === undefined ? null : yield* fetchOf(ahead);
            yield* feed(bytes);
          }
          if (span.end > held.start)
            yield* feed(
              held.bytes.subarray(
                Math.max(span.start, held.start) - held.start,
                span.end - held.start,
              ),
            );
          if (inflater !== null) yield* inflater.end;
          yield* out.end;
        }),
      );

  const answered = (
    sent: Result.Result<
      HttpClientResponse.HttpClientResponse,
      HttpClientError.HttpClientError
    >,
    what: string,
  ): Effect.Effect<
    HttpClientResponse.HttpClientResponse | WebDavReason,
    SourceReadFailed
  > => {
    if (Result.isFailure(sent)) {
      const told = unreached(sent.failure, what);
      return isReason(told) ? Effect.succeed(told) : Effect.fail(told);
    }
    const response = sent.success;
    if (response.status === 401 || response.status === 403)
      return Effect.succeed(refusedBy(response));
    if (response.status === 404)
      return Effect.succeed({ kind: "not-in-source" });
    if (response.status === 200 || response.status === 206)
      return Effect.succeed(response);
    return Effect.fail(
      failed(
        "failed",
        `The WebDAV server answered ${response.status} to ${what}`,
      ),
    );
  };

  const unavailable = (reason: WebDavReason) =>
    ({ kind: "unavailable", reason }) as const;

  const locate: WebDav["locate"] = Effect.fnUntraced(
    function* (access, attachment) {
      const { file, key } = attachment;
      if (
        file === null ||
        attachment.linkMode === null ||
        !SYNCED_LINK_MODES.has(attachment.linkMode) ||
        !ITEM_KEY.test(key)
      )
        return unavailable({ kind: "not-in-source" });
      const auth = basicOf(access);
      const url = `${access.root}${key}.zip`;
      const [prop, head] = yield* Effect.all(
        [
          Effect.result(
            send(
              ask("GET", `${access.root}${key}.prop`, {
                auth,
                range: `bytes=0-${PROP_BYTES - 1}`,
              }),
            ),
          ),
          Effect.result(send(ask("HEAD", url, { auth }))),
        ],
        { concurrency: 2 },
      );

      const propAnswer = yield* answered(prop, "the request for .prop");
      if (!("status" in propAnswer)) return unavailable(propAnswer);
      yield* Effect.logDebug("The WebDAV server answered .prop").pipe(
        Effect.annotateLogs({ status: propAnswer.status }),
      );
      const propBytes = yield* bodyOf(propAnswer);
      const ranged = answersRange(propAnswer, propBytes.byteLength);
      const propLength = propAnswer.headers["content-length"];
      if (
        (propAnswer.status === 206 && !ranged) ||
        (propLength !== undefined &&
          propLength !== String(propBytes.byteLength)) ||
        (propAnswer.status === 200 &&
          propAnswer.headers["content-range"] !== undefined)
      )
        return yield* failed(
          "failed",
          "The WebDAV server returned an invalid .prop range",
        );
      const said = propOf(new TextDecoder().decode(propBytes));
      if (said === null) return unavailable({ kind: "unreadable-zip" });
      if (said.md5 !== null && said.md5 !== file.md5)
        return unavailable({ kind: "file-changed" });

      const headAnswer = yield* answered(head, "the size request of the ZIP");
      if (!("status" in headAnswer)) return unavailable(headAnswer);
      const size = Number(
        /^\d+$/u.exec(headAnswer.headers["content-length"] ?? "")?.[0] ??
          Number.NaN,
      );
      if (!Number.isSafeInteger(size) || size <= 0)
        return unavailable({
          kind: "over-size-limit",
          size: null,
          limit: WHOLE_FILE_LIMIT,
        });
      if (!ranged && size > WHOLE_FILE_LIMIT)
        return unavailable({ kind: "no-range", size, limit: WHOLE_FILE_LIMIT });

      const zip: ZipFile = { url, auth, size };
      const tailStart = ranged ? Math.max(0, size - rangeBytes) : 0;
      const tail = yield* getPart(
        zip,
        ranged ? { start: tailStart, end: size } : null,
      );
      if (tail.kind === "reason") return unavailable(tail.reason);
      const held = { start: tailStart, bytes: tail.bytes };
      const plan = zipPlanOf(held.bytes, size, WEBDAV_FILE_LIMIT);
      yield* Effect.logDebug("The ZIP on the WebDAV server was read").pipe(
        Effect.annotateLogs({
          zip: plan.kind,
          method: plan.kind === "plan" ? plan.entry.method : null,
          ranged,
        }),
      );
      switch (plan.kind) {
        case "plan":
          break;
        case "several-entries":
          return unavailable({ kind: "several-files" });
        case "too-large":
          return unavailable({
            kind: "over-size-limit",
            size: plan.size,
            limit: WEBDAV_FILE_LIMIT,
          });
        default:
          return unavailable({ kind: "unreadable-zip" });
      }
      if (file.size !== null && file.size !== plan.entry.size)
        return unavailable({ kind: "file-changed" });
      const source: WholeSource = {
        kind: "whole",
        md5: file.md5,
        size: plan.entry.size,
        download: downloadOf({ zip, plan, held, expected: file.md5 }),
      };
      return { kind: "file", source, name: attachment.name };
    },
  );

  return { locate };
}
