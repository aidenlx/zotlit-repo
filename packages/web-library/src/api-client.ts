import type { Stream } from "effect";
import {
  Clock,
  Duration,
  Effect,
  Option,
  Redacted,
  Ref,
  Result,
  Schema,
  Semaphore,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { HttpApiClient } from "effect/http-api";

import type { RetryDelay } from "@zotlit/shared/retry-delay";
import {
  backoffMs,
  retryAfterMs,
  retryAt,
  retryDelayMs,
  sleepForRetry,
} from "@zotlit/shared/retry-delay";
import { makeClient, WEB_API_ORIGIN, ZoteroWebApi } from "@zotlit/zotero-api";
import { ZOTERO_VOCABULARY } from "@zotlit/zotero-types/vocabulary";

import type { WebApiError } from "./errors.ts";
import {
  ReplicaStorageError,
  WebApiNetworkError,
  WebApiNoAccess,
  WebApiProtocolError,
  WebApiRateLimited,
} from "./errors.ts";
import type { VersionPages } from "./version-pages.ts";
import { readVersionPages, VersionMapInvalid } from "./version-pages.ts";

const isReplicaStorageError = Schema.is(ReplicaStorageError);
const isVersionMapInvalid = Schema.is(VersionMapInvalid);

const HEADER_SAFE_KEY = /^[\x21-\x7e]+$/;

export function isHeaderSafeKey(apiKey: Redacted.Redacted<string>): boolean {
  return HEADER_SAFE_KEY.test(Redacted.value(apiKey));
}
export const MAX_CONCURRENT_REQUESTS = 4;
// Zotero 213b0d7d7, chrome/content/zotero/xpcom/sync/syncAPIClient.js. ZotLit also sets a minimum for server delays.
export const RATE_LIMIT_DELAYS_SECONDS = [30, 60, 300] as const;
const rateDelays = RATE_LIMIT_DELAYS_SECONDS.map((seconds) =>
  retryDelayMs(seconds * 1000),
);
const rateDelayAt = (position: number) =>
  rateDelays[Math.min(position, rateDelays.length - 1)]!;

export const MAX_THROTTLED_ATTEMPTS = 5;
export const MAX_TRANSIENT_ATTEMPTS = 3;

export interface RequestPause {
  readonly until: Effect.Effect<number>;
  readonly extend: (delay: RetryDelay) => Effect.Effect<number>;
}

export const makeRequestPause: Effect.Effect<RequestPause> = Effect.map(
  Ref.make(0),
  (deadline) => ({
    until: Ref.get(deadline),
    extend: (delay) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Ref.updateAndGet(deadline, (before) =>
          Math.max(before, retryAt(now, delay)),
        ),
      ),
  }),
);

export interface RequestPauses {
  readonly endpoint: RequestPause;
  readonly credential: RequestPause;
}

export interface WebApiClientOptions {
  readonly apiKey: Redacted.Redacted<string>;
  readonly baseUrl?: string;
  readonly onWait?: (untilMillis: number) => void;
  readonly pauses?: RequestPauses;
}

const answerOf = <const Endpoint extends WebApiEndpointName>(
  endpoint: Endpoint,
) => HttpApiClient.decodeResponse(ZoteroWebApi, { group: "webApi", endpoint });

type WebApiEndpointName =
  | "currentKey"
  | "groupVersions"
  | "group"
  | "collectionVersions"
  | "topItemVersions"
  | "itemVersions"
  | "items"
  | "collections"
  | "deleted"
  | "settings";

export const decodeAnswer = {
  currentKey: answerOf("currentKey"),
  groupVersions: answerOf("groupVersions"),
  group: answerOf("group"),
  collectionVersions: answerOf("collectionVersions"),
  topItemVersions: answerOf("topItemVersions"),
  itemVersions: answerOf("itemVersions"),
  items: answerOf("items"),
  collections: answerOf("collections"),
  deleted: answerOf("deleted"),
  settings: answerOf("settings"),
};

const connect = ({
  apiKey,
  baseUrl,
}: Pick<WebApiClientOptions, "apiKey"> & { baseUrl: string }) =>
  makeClient(ZoteroWebApi, {
    baseUrl,
    transformClient: (client) =>
      HttpClient.transformResponse(
        HttpClient.mapRequest(
          client,
          HttpClientRequest.setHeaders({
            "Zotero-API-Key": Redacted.value(apiKey),
            "Zotero-Schema-Version": String(ZOTERO_VOCABULARY.version),
          }),
        ),
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "error",
        }),
      ),
  }).pipe(Effect.map(({ webApi }) => webApi));

export type WebApiMethods = Effect.Success<ReturnType<typeof connect>>;

export type WebApiSend = (
  api: WebApiMethods,
) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  HttpClientError.HttpClientError
>;

export type WebApiDecode<A, E> = (
  response: HttpClientResponse.HttpClientResponse,
) => Effect.Effect<A, E>;

export interface WebApiRead<A, E> {
  readonly path: string;
  readonly send: WebApiSend;
  readonly decode: WebApiDecode<A, E>;
}

export interface WebApiClient {
  readonly read: <A, E>(
    request: WebApiRead<A, E>,
  ) => Effect.Effect<A, WebApiError | ReplicaStorageError>;
  readonly readVersions: <E, BodyError>(
    request: WebApiRead<
      {
        readonly headers: { readonly "last-modified-version": number };
        readonly body: Stream.Stream<Uint8Array, BodyError>;
      },
      E
    > & { readonly pages: VersionPages },
  ) => Effect.Effect<number, WebApiError | ReplicaStorageError>;
}

interface Exchanged<A> {
  readonly response: HttpClientResponse.HttpClientResponse;
  readonly burst: number;
  readonly answer:
    | Result.Result<
        A,
        WebApiNetworkError | WebApiProtocolError | ReplicaStorageError
      >
    | undefined;
}

function networkError(path: string, cause: unknown): WebApiNetworkError {
  return WebApiNetworkError.make({
    message: `The request to ${path} failed (${Error.isError(cause) ? cause.name : typeof cause})`,
    path,
  });
}

function unreadable(path: string, cause: unknown) {
  if (isReplicaStorageError(cause)) return cause;
  if (isVersionMapInvalid(cause)) {
    return WebApiProtocolError.make({
      message: `The answer to ${path} is not a supported version map: ${cause.message}`,
      path,
      reason: "body",
    });
  }
  const reason = HttpClientError.isHttpClientError(cause)
    ? cause.reason
    : undefined;
  const malformed =
    Schema.isSchemaError(cause) ||
    reason?._tag === "EmptyBodyError" ||
    (reason?._tag === "DecodeError" &&
      (reason.cause === undefined || reason.cause instanceof SyntaxError));
  if (!malformed) return networkError(path, reason ? reason.cause : cause);
  return WebApiProtocolError.make({
    message: `The answer to ${path} is not what the Web API contract declares`,
    path,
    reason: "body",
  });
}

function release(response: HttpClientResponse.HttpClientResponse) {
  return Effect.promise(async () => {
    await Option.getOrUndefined(
      HttpClientResponse.toWeb(response),
    )?.body?.cancel();
  });
}

export const makeWebApiClient = Effect.fnUntraced(function* ({
  apiKey,
  baseUrl = WEB_API_ORIGIN,
  onWait,
  pauses,
}: WebApiClientOptions) {
  const api = yield* connect({ apiKey, baseUrl });
  const permits = yield* Semaphore.make(MAX_CONCURRENT_REQUESTS);
  const endpoint = pauses?.endpoint ?? (yield* makeRequestPause);
  const credential = pauses?.credential ?? (yield* makeRequestPause);
  const rateDelay = yield* Ref.make({ position: 0, burst: 0 });
  const nextRateDelay = (burst: number) =>
    Ref.modify(rateDelay, (state) =>
      state.burst === burst
        ? [
            rateDelayAt(state.position),
            { position: state.position + 1, burst: burst + 1 },
          ]
        : [undefined, state],
    );

  const pause = (deadline: RequestPause, delay: RetryDelay) =>
    Effect.map(deadline.extend(delay), (until) => onWait?.(until));

  const waitWhilePaused = Effect.gen(function* () {
    for (;;) {
      const now = yield* Clock.currentTimeMillis;
      const endpointUntil = yield* endpoint.until;
      const credentialUntil = yield* credential.until;
      const until = Math.max(endpointUntil, credentialUntil);
      if (now >= until) return;
      onWait?.(until);
      yield* Effect.sleep(Duration.millis(until - now));
    }
  });

  const exchange = <A, E>({ path, send, decode }: WebApiRead<A, E>) =>
    permits.withPermit(
      Effect.andThen(
        waitWhilePaused,
        Effect.flatMap(Ref.get(rateDelay), ({ burst }) =>
          send(api).pipe(
            Effect.mapError((error) => networkError(path, error.reason.cause)),
            Effect.flatMap((response) =>
              response.status === 200 || response.status === 304
                ? decode(response).pipe(
                    Effect.mapError((cause) => unreadable(path, cause)),
                    Effect.result,
                    Effect.flatMap((answer) =>
                      Result.isFailure(answer) &&
                      answer.failure._tag === "WebApiNetworkError"
                        ? Effect.fail(answer.failure)
                        : Effect.succeed<Exchanged<A>>({
                            response,
                            burst,
                            answer,
                          }),
                    ),
                  )
                : Effect.as(release(response), {
                    response,
                    burst,
                    answer: undefined,
                  } satisfies Exchanged<A>),
            ),
          ),
        ),
      ),
    );

  const read = Effect.fnUntraced(function* <A, E>(
    request: WebApiRead<A, E>,
  ): Effect.fn.Return<A, WebApiError | ReplicaStorageError> {
    const { path } = request;
    let throttledAttempts = 0;
    let transientAttempts = 0;
    const retryTransient = Effect.fnUntraced(function* (status: number | null) {
      transientAttempts += 1;
      if (transientAttempts >= MAX_TRANSIENT_ATTEMPTS) return false;
      const delay = rateDelayAt(transientAttempts - 1);
      yield* Effect.logDebug(
        "A request to the Zotero Web API failed; it runs again",
      ).pipe(Effect.annotateLogs({ path, status, seconds: delay / 1000 }));
      yield* sleepForRetry(delay);
      return true;
    });
    for (;;) {
      const sent = yield* exchange(request).pipe(Effect.result);
      if (sent._tag === "Failure") {
        if (yield* retryTransient(null)) continue;
        return yield* sent.failure;
      }
      const { response, burst, answer } = sent.success;
      const backoff = backoffMs(response.headers);
      if (backoff !== undefined) {
        yield* Effect.logDebug("The Zotero Web API asked for a pause").pipe(
          Effect.annotateLogs({ path, seconds: backoff / 1000 }),
        );
        yield* pause(endpoint, backoff);
      }
      const retryAfter = retryAfterMs(response.headers);
      const throttled =
        response.status === 429 ||
        (response.status === 503 && retryAfter !== undefined);
      if (throttled) {
        throttledAttempts += 1;
        const delay = retryAfter ?? (yield* nextRateDelay(burst));
        yield* Effect.logDebug(
          "The Zotero Web API limited the request rate",
        ).pipe(
          Effect.annotateLogs({
            path,
            status: response.status,
            seconds: delay === undefined ? undefined : delay / 1000,
          }),
        );
        if (delay !== undefined)
          yield* pause(response.status === 429 ? credential : endpoint, delay);
        if (throttledAttempts >= MAX_THROTTLED_ATTEMPTS) {
          return yield* WebApiRateLimited.make({
            message: `The Zotero Web API refused ${path} ${throttledAttempts} times for its rate limit`,
            path,
            attempts: throttledAttempts,
          });
        }
        continue;
      }
      if (response.status === 403 || response.status === 404) {
        return yield* WebApiNoAccess.make({
          message: `The Zotero Web API answered ${response.status} to ${path}: the key cannot read it`,
          path,
        });
      }
      if (response.status === 409 && path.endsWith("/deleted")) {
        return yield* WebApiProtocolError.make({
          message: `The deletion log of ${path} starts after the stored version`,
          path,
          reason: "deleteLogExpired",
          status: 409,
        });
      }
      if (response.status >= 500 && (yield* retryTransient(response.status))) {
        continue;
      }
      if (answer === undefined) {
        return yield* WebApiProtocolError.make({
          message: `The Zotero Web API answered ${response.status} to ${path}`,
          path,
          reason: "status",
          status: response.status,
        });
      }
      yield* Ref.update(rateDelay, ({ burst }) => ({ position: 0, burst }));
      if (Result.isFailure(answer)) return yield* answer.failure;
      return answer.success;
    }
  });

  return {
    read,
    readVersions: ({ pages, decode, ...request }) =>
      read({
        ...request,
        decode: (response) =>
          Effect.flatMap(decode(response), ({ headers, body }) =>
            Effect.as(
              readVersionPages(body, pages),
              headers["last-modified-version"],
            ),
          ),
      }),
  } satisfies WebApiClient;
});
