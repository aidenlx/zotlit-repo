import type {
  AttachmentFileAnswer,
  Md5,
  WholeSource,
} from "#worker/attachment-file/source.ts";
import { Clock, Effect, Redacted, Ref, Stream } from "effect";
import type { HttpClientError } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { FileTransfer } from "@zotlit/plugin-kernel/file-transfer.ts";
import type { RetryDelay } from "@zotlit/shared/retry-delay";
import {
  decodeRetryResponse,
  retryAt,
  retryDelayMs,
} from "@zotlit/shared/retry-delay";
import { makeClient, ZoteroWebApi } from "@zotlit/zotero-api";

import type { SourceReason } from "./file-sync.ts";
import { verifiedOutput } from "./verified-output.ts";

import { SourceReadFailed } from "#worker/attachment-file/source.ts";

/**
 * The largest file that a whole source downloads (decision 5 of the
 * attachment-loading plan): `requestUrl` ended the app above 32 MiB on a
 * Pixel 7a. A source learns the size before the download.
 */
export const WHOLE_FILE_LIMIT = 20 * 1024 * 1024;

export interface ZoteroLibraryRef {
  readonly type: "users" | "groups";
  readonly id: number;
}

export interface WebApiAccess {
  readonly apiKey: Redacted.Redacted<string>;
  readonly baseUrl: string;
}

export interface ZoteroStorageAttachment {
  readonly library: ZoteroLibraryRef;
  readonly key: string;
  readonly linkMode: number | null;
  readonly file: { readonly md5: Md5; readonly size: number | null } | null;
  readonly name: string;
}

export type ZoteroStorageReason = Extract<
  SourceReason,
  {
    readonly kind:
      | "not-in-source"
      | "over-size-limit"
      | "no-file-access"
      | "rate-limited"
      | "offline";
  }
>;

export interface ZoteroStorageTransport {
  readonly webApi: HttpClient.HttpClient;
  readonly files: HttpClient.HttpClient;
  readonly probeStreaming?: boolean;
}

export interface ZoteroStorage {
  /**
   * The whole source of the attachment's file in Zotero storage, or why
   * there is none. It downloads nothing; its size comes from the file host.
   */
  locate(
    access: WebApiAccess,
    attachment: ZoteroStorageAttachment,
  ): Effect.Effect<AttachmentFileAnswer<ZoteroStorageReason>, SourceReadFailed>;
}

const STORED_FILE_LINK_MODES: ReadonlySet<number> = new Set([0, 1]);

/** The longest file address the source uses; the measured one has 611 characters. */
const FILE_ADDRESS_MAX = 4096;

/**
 * The address of a file on the file host, as `/file/view/url` answers it:
 * one absolute `https:` address with no user and no password, of at most
 * `FILE_ADDRESS_MAX` printable characters. The host is not checked: Zotero
 * sets it, and the file host never gets the key.
 */
type FileAddress = string & { readonly FileAddress: unique symbol };

function fileAddressOf(body: string): FileAddress | null {
  const address = body.trim();
  if (address.length > FILE_ADDRESS_MAX || !/^[\x21-\x7e]+$/.test(address))
    return null;
  const url = URL.parse(address);
  return url !== null &&
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === ""
    ? (address as FileAddress)
    : null;
}

/** The status of the file host for an address that has expired (measured on 2026-12-11). */
const EXPIRED = 410;

const RATE_LIMIT_PAUSE = retryDelayMs(30_000);

const failed = (reason: SourceReadFailed["reason"], message: string) =>
  SourceReadFailed.make({ reason, message });

const failureWithoutAddress = (
  error: HttpClientError.HttpClientError,
  what: string,
): SourceReadFailed | "offline" =>
  error.reason._tag === "TransportError"
    ? "offline"
    : failed("failed", `${what} failed: ${error.reason._tag}`);

const downloadFailed =
  (offline: string) =>
  (error: HttpClientError.HttpClientError): SourceReadFailed => {
    const told = failureWithoutAddress(error, "The download");
    return told === "offline" ? failed("offline", offline) : told;
  };

type Located =
  | { readonly kind: "address"; readonly url: FileAddress }
  | { readonly kind: "unavailable"; readonly reason: ZoteroStorageReason };

/**
 * Zotero storage as a whole source. The Web API key goes only to the Web
 * API, with `redirect: "manual"`; the file host gets the signed address with
 * no key. The size comes from the file host before any download, and a file
 * over the transport limit is never downloaded. Backoff on any answer, a 429,
 * and a 503 with Retry-After pause the source: while the pause holds, it
 * answers `rate-limited` with no request, as an open does not wait minutes.
 */
export const makeZoteroStorage = Effect.fnUntraced(function* (
  transport: ZoteroStorageTransport,
) {
  const { files } = transport;

  const pausedUntil = yield* Ref.make(0);
  const pauseFor = (delay: RetryDelay) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Ref.update(pausedUntil, (until) => Math.max(until, retryAt(now, delay))),
    );
  const paused = Effect.zipWith(
    Ref.get(pausedUntil),
    Clock.currentTimeMillis,
    (until, now) => now < until,
  );

  const webApi = (access: WebApiAccess) =>
    makeClient(ZoteroWebApi, {
      baseUrl: access.baseUrl,
      transformClient: (client) =>
        HttpClient.transformResponse(
          HttpClient.mapRequest(
            client,
            HttpClientRequest.setHeader(
              "Zotero-API-Key",
              Redacted.value(access.apiKey),
            ),
          ),
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "manual",
            credentials: "omit",
            cache: "no-store",
          }),
        ),
    }).pipe(
      Effect.map(({ webApi: api }) => api),
      Effect.provideService(HttpClient.HttpClient, transport.webApi),
    );

  const addressOf = Effect.fnUntraced(function* (
    access: WebApiAccess,
    attachment: ZoteroStorageAttachment,
  ): Effect.fn.Return<Located, SourceReadFailed> {
    if (yield* paused)
      return { kind: "unavailable", reason: { kind: "rate-limited" } };
    const api = yield* webApi(access);
    const sent = yield* api
      .fileViewUrl({
        params: {
          libraryType: attachment.library.type,
          libraryID: attachment.library.id,
          itemKey: attachment.key,
        },
        responseMode: "response-only",
      })
      .pipe(
        Effect.mapBoth({
          onSuccess: (raw) => ({ ...decodeRetryResponse(raw), text: raw.text }),
          onFailure: (error) =>
            failureWithoutAddress(error, "The request for the file address"),
        }),
        Effect.result,
      );
    if (sent._tag === "Failure") {
      if (sent.failure === "offline")
        return { kind: "unavailable", reason: { kind: "offline" } };
      return yield* sent.failure;
    }
    const response = sent.success;
    const { backoffMs, retryAfterMs } = response;
    if (backoffMs !== undefined) yield* pauseFor(backoffMs);
    if (response.status === 429)
      yield* pauseFor(retryAfterMs ?? RATE_LIMIT_PAUSE);
    if (response.status === 503 && retryAfterMs !== undefined)
      yield* pauseFor(retryAfterMs);
    yield* Effect.logDebug(
      "Zotero answered the request for a file address",
    ).pipe(Effect.annotateLogs({ status: response.status }));
    switch (response.status) {
      case 200: {
        const body = yield* response.text.pipe(
          Effect.mapError((error) =>
            failed(
              "failed",
              `The file address did not arrive: ${error.reason._tag}`,
            ),
          ),
        );
        const url = fileAddressOf(body);
        if (url === null)
          return yield* failed(
            "failed",
            "Zotero answered something other than one https address to the request for a file address",
          );
        return { kind: "address", url };
      }
      case 403:
        return { kind: "unavailable", reason: { kind: "no-file-access" } };
      case 404:
        return { kind: "unavailable", reason: { kind: "not-in-source" } };
      case 429:
        return { kind: "unavailable", reason: { kind: "rate-limited" } };
      default:
        if (response.status === 503 && retryAfterMs !== undefined)
          return { kind: "unavailable", reason: { kind: "rate-limited" } };
        return yield* failed(
          "failed",
          `Zotero answered ${response.status} to the request for a file address`,
        );
    }
  });

  const sizeAt = Effect.fnUntraced(function* (
    url: FileAddress,
  ): Effect.fn.Return<
    { size: number | null; streams: boolean } | "offline",
    SourceReadFailed
  > {
    let streams = false;
    const sent = yield* files.execute(HttpClientRequest.head(url)).pipe(
      Effect.provideService(FileTransfer, {
        kind: "probe",
        route: (value) => {
          streams = value;
        },
      }),
      Effect.mapError((error) =>
        failureWithoutAddress(error, "The size request"),
      ),
      Effect.result,
    );
    if (sent._tag === "Failure") {
      if (sent.failure === "offline") return "offline";
      return yield* sent.failure;
    }
    const response = sent.success;
    if (response.status !== 200)
      return yield* failed(
        "failed",
        `The file host answered ${response.status} to the size request`,
      );
    const header = response.headers["content-length"];
    const length =
      header !== undefined && /^\d+$/.test(header) ? Number(header) : 0;
    return {
      size: Number.isSafeInteger(length) && length > 0 ? length : null,
      streams,
    };
  });

  const locate: ZoteroStorage["locate"] = Effect.fnUntraced(
    function* (access, attachment) {
      const { file } = attachment;
      if (
        file === null ||
        attachment.linkMode === null ||
        !STORED_FILE_LINK_MODES.has(attachment.linkMode)
      )
        return { kind: "unavailable", reason: { kind: "not-in-source" } };
      if (
        !transport.probeStreaming &&
        file.size !== null &&
        file.size > WHOLE_FILE_LIMIT
      )
        return {
          kind: "unavailable",
          reason: {
            kind: "over-size-limit",
            size: file.size,
            limit: WHOLE_FILE_LIMIT,
          },
        };
      const located = yield* addressOf(access, attachment);
      if (located.kind === "unavailable") return located;
      const measured = yield* sizeAt(located.url);
      if (measured === "offline")
        return { kind: "unavailable", reason: { kind: "offline" } };
      const { size, streams } = measured;
      const limit =
        transport.probeStreaming && streams
          ? Number.MAX_SAFE_INTEGER
          : WHOLE_FILE_LIMIT;
      if (size === null || size > limit)
        return {
          kind: "unavailable",
          reason: { kind: "over-size-limit", size, limit },
        };
      const get = (url: FileAddress) =>
        files
          .execute(HttpClientRequest.get(url))
          .pipe(
            Effect.provideService(
              FileTransfer,
              size > WHOLE_FILE_LIMIT ? { kind: "stream" } : undefined,
            ),
            Effect.mapError(
              downloadFailed("The file host could not be reached"),
            ),
          );
      const renewed = Effect.gen(function* () {
        const again = yield* addressOf(access, attachment);
        if (again.kind === "unavailable")
          return yield* failed(
            again.reason.kind === "offline" ? "offline" : "failed",
            `Zotero gave no new file address: ${again.reason.kind}`,
          );
        const sizeNow = yield* sizeAt(again.url);
        if (sizeNow === "offline")
          return yield* failed("offline", "The file host could not be reached");
        if (sizeNow.size === null)
          return yield* failed("failed", "The file host gave no size");
        if (sizeNow.size !== size)
          return yield* failed("changed", "The file changed in Zotero storage");
        return yield* get(again.url);
      });

      const download = Effect.gen(function* () {
        const first = yield* get(located.url);
        const response = first.status === EXPIRED ? yield* renewed : first;
        if (response.status !== 200)
          return yield* failed(
            "failed",
            `The file host answered ${response.status} to the download`,
          );
        return response;
      });

      const source: WholeSource = {
        kind: "whole",
        md5: file.md5,
        size,
        download: (write) =>
          Effect.gen(function* () {
            const response = yield* download;
            const out = verifiedOutput(
              { size, md5: file.md5 },
              "changed",
              write,
            );
            yield* response.stream.pipe(
              Stream.mapError(downloadFailed("The download stopped")),
              Stream.runForEach((bytes) => out.push(bytes)),
            );
            yield* out.end;
          }),
      };
      return { kind: "file", source, name: attachment.name };
    },
  );

  return { locate } satisfies ZoteroStorage;
});
