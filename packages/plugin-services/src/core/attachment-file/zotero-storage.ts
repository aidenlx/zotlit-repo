import type {
  AttachmentFileAnswer,
  Md5,
  WholeSource,
} from "#worker/attachment-file/source.ts";
import { md5 } from "@noble/hashes/legacy.js";
import { Clock, Effect, Redacted, Ref } from "effect";
import type { HttpClientError, HttpClientResponse } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { makeClient, ZoteroWebApi } from "@zotlit/zotero-api";

import type { SourceReason } from "./file-sync.ts";

import {
  downloadOfBytes,
  SourceReadFailed,
} from "#worker/attachment-file/source.ts";

/**
 * The largest file that a whole source downloads (decision 5 of the
 * attachment-loading plan): Obsidian's `requestUrl` ends the app above
 * 32 MiB on a Pixel 7a. A source learns the size before the download.
 */
export const WHOLE_FILE_LIMIT = 20 * 1024 * 1024;

/** The library of an attachment, as a Web API path names it. */
export interface ZoteroLibraryRef {
  readonly type: "users" | "groups";
  readonly id: number;
}

/** The Web API key of the online library and the address it reads. */
export interface WebApiAccess {
  readonly apiKey: Redacted.Redacted<string>;
  readonly baseUrl: string;
}

/** What the replica knows of an attachment before any request. */
export interface ZoteroStorageAttachment {
  readonly library: ZoteroLibraryRef;
  readonly key: string;
  /** Zotero's link mode; only an imported file or URL has a stored file. */
  readonly linkMode: number | null;
  /** The md5 and size of the file that the replica names; `null`: none. */
  readonly file: { readonly md5: Md5; readonly size: number | null } | null;
  /** The file name, shown as the title of the tab. */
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

/**
 * How the source reaches Zotero. `fetch` sends the requests that carry the
 * key to the Web API, always with `redirect: "manual"`, so a redirect is an
 * answer and never a second request; the page's `fetch` when absent. `files` reads the signed address of the file host, which
 * sends no CORS headers, and carries no key.
 */
export interface ZoteroStorageTransport {
  readonly fetch?: typeof globalThis.fetch;
  readonly files: HttpClient.HttpClient;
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

/** Zotero's link modes of a file in its storage: an imported file or URL. */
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

/**
 * The pause after a 429 with no Retry-After: the first step of the sync's
 * wait (RATE_LIMIT_DELAYS_SECONDS of @zotlit/web-library).
 */
const RATE_LIMIT_PAUSE_SECONDS = 30;

const failed = (reason: SourceReadFailed["reason"], message: string) =>
  SourceReadFailed.make({ reason, message });

function wholeSeconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const seconds = Number(value);
  return Number.isInteger(seconds) && seconds >= 0 ? seconds : undefined;
}

/** A failed request, told by its kind alone: its request names the address. */
const transportOf = (
  error: HttpClientError.HttpClientError,
  what: string,
): SourceReadFailed | "offline" =>
  error.reason._tag === "TransportError"
    ? "offline"
    : failed("failed", `${what} failed: ${error.reason._tag}`);

/** The md5 as lowercase hex, with no Uint8Array.prototype.toHex (Android System WebView 133 lacks it). */
const md5Of = (bytes: Uint8Array) =>
  Array.from(md5(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

type Located =
  | { readonly kind: "address"; readonly url: FileAddress }
  | { readonly kind: "unavailable"; readonly reason: ZoteroStorageReason };

/**
 * Zotero storage as a whole source. The Web API key goes only to the Web
 * API, with `redirect: "manual"`; the file host gets the signed address with
 * no key. The size comes from the file host before any download, and a file
 * over `WHOLE_FILE_LIMIT` is never downloaded. Backoff on any answer, a 429,
 * and a 503 with Retry-After pause the source: while the pause holds, it
 * answers `rate-limited` with no request, as an open does not wait minutes.
 */
export const makeZoteroStorage = Effect.fnUntraced(function* (
  transport: ZoteroStorageTransport,
) {
  const pausedUntil = yield* Ref.make(0);
  const pauseFor = (seconds: number) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Ref.update(pausedUntil, (until) => Math.max(until, now + seconds * 1000)),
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
          (response) =>
            Effect.provideService(
              transport.fetch === undefined
                ? response
                : Effect.provideService(
                    response,
                    FetchHttpClient.Fetch,
                    transport.fetch,
                  ),
              FetchHttpClient.RequestInit,
              { redirect: "manual", credentials: "omit", cache: "no-store" },
            ),
        ),
    }).pipe(
      Effect.map(({ webApi: api }) => api),
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the Web API client of the source is the entry point of its fetch transport
      Effect.provide(FetchHttpClient.layer),
    );

  /** Reads the pause that an answer asks for, from any status. */
  const heed = (response: HttpClientResponse.HttpClientResponse) =>
    Effect.gen(function* () {
      const backoff = wholeSeconds(response.headers["backoff"]);
      if (backoff !== undefined) yield* pauseFor(backoff);
      const retryAfter = wholeSeconds(response.headers["retry-after"]);
      if (response.status === 429)
        yield* pauseFor(retryAfter ?? RATE_LIMIT_PAUSE_SECONDS);
      if (response.status === 503 && retryAfter !== undefined)
        yield* pauseFor(retryAfter);
    });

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
        Effect.mapError((error) =>
          transportOf(error, "The request for the file address"),
        ),
        Effect.result,
      );
    if (sent._tag === "Failure") {
      if (sent.failure === "offline")
        return { kind: "unavailable", reason: { kind: "offline" } };
      return yield* sent.failure;
    }
    const response = sent.success;
    yield* heed(response);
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
        if (
          response.status === 503 &&
          wholeSeconds(response.headers["retry-after"]) !== undefined
        )
          return { kind: "unavailable", reason: { kind: "rate-limited" } };
        return yield* failed(
          "failed",
          `Zotero answered ${response.status} to the request for a file address`,
        );
    }
  });

  /** The size that the file host gives for `url`, or `null` when it gives no positive size. */
  const sizeAt = Effect.fnUntraced(function* (
    url: FileAddress,
  ): Effect.fn.Return<number | null | "offline", SourceReadFailed> {
    const sent = yield* transport.files
      .execute(HttpClientRequest.head(url))
      .pipe(
        Effect.mapError((error) => transportOf(error, "The size request")),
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
    const length = Number(
      /^\d+$/.exec(response.headers["content-length"] ?? "")?.[0] ?? Number.NaN,
    );
    return Number.isSafeInteger(length) && length > 0 ? length : null;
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
      if (file.size !== null && file.size > WHOLE_FILE_LIMIT)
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
      // The replica's size passed the limit above, so the larger of the two
      // sizes is under it here.
      const size = yield* sizeAt(located.url);
      if (size === "offline")
        return { kind: "unavailable", reason: { kind: "offline" } };
      if (size === null || size > WHOLE_FILE_LIMIT)
        return {
          kind: "unavailable",
          reason: { kind: "over-size-limit", size, limit: WHOLE_FILE_LIMIT },
        };
      /**
       * A GET of the located address. An address that has expired by then (a
       * slow HEAD, a suspended app) is asked again once, and its size checked
       * again, before a second GET.
       */
      const get = (url: FileAddress) =>
        transport.files.execute(HttpClientRequest.get(url)).pipe(
          Effect.mapError((error) => {
            const told = transportOf(error, "The download");
            return told === "offline"
              ? failed("offline", "The file host could not be reached")
              : told;
          }),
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
        if (sizeNow === null)
          return yield* failed("failed", "The file host gave no size");
        if (sizeNow !== size)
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
        const buffer = yield* response.arrayBuffer.pipe(
          Effect.mapError((error) => {
            const told = transportOf(error, "The download");
            return told === "offline"
              ? failed("offline", "The download stopped")
              : told;
          }),
        );
        const bytes = new Uint8Array(buffer);
        if (bytes.byteLength !== size || md5Of(bytes) !== file.md5)
          return yield* failed(
            "changed",
            "The downloaded file is not the file that the library names",
          );
        return bytes;
      });

      const source: WholeSource = {
        kind: "whole",
        md5: file.md5,
        size,
        download: downloadOfBytes(download),
      };
      return { kind: "file", source, name: attachment.name };
    },
  );

  return { locate } satisfies ZoteroStorage;
});
