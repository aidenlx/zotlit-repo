import {
  Clock,
  Duration,
  Effect,
  Redacted,
  Ref,
  Schema,
  Semaphore,
} from "effect";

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
import { readVersionPages } from "./version-pages.ts";

const isReplicaStorageError = Schema.is(ReplicaStorageError);

export type WebApiFetch = (
  url: string,
  init: {
    readonly method: "GET";
    readonly headers: Readonly<Record<string, string>>;
    readonly redirect: "error";
    readonly signal: AbortSignal;
  },
) => Promise<Response>;

export const ZOTERO_API_BASE_URL = "https://api.zotero.org";

const HEADER_SAFE_KEY = /^[\x21-\x7e]+$/;

export function isHeaderSafeKey(apiKey: Redacted.Redacted<string>): boolean {
  return HEADER_SAFE_KEY.test(Redacted.value(apiKey));
}
export const MAX_CONCURRENT_REQUESTS = 4;
export const RATE_LIMIT_DELAYS_SECONDS = [30, 60, 300] as const;
export const MAX_THROTTLED_ATTEMPTS = 5;
export const MAX_TRANSIENT_ATTEMPTS = 3;

export interface RequestPause {
  readonly until: Effect.Effect<number>;
  readonly extend: (until: number) => Effect.Effect<number>;
}

export const makeRequestPause: Effect.Effect<RequestPause> = Effect.map(
  Ref.make(0),
  (deadline) => ({
    until: Ref.get(deadline),
    extend: (until) =>
      Ref.updateAndGet(deadline, (before) => Math.max(before, until)),
  }),
);

export interface RequestPauses {
  readonly endpoint: RequestPause;
  readonly credential: RequestPause;
}

export interface WebApiClientOptions {
  readonly apiKey: Redacted.Redacted<string>;
  readonly fetch: WebApiFetch;
  readonly baseUrl?: string;
  readonly onWait?: (untilMillis: number) => void;
  readonly pauses?: RequestPauses;
}

export interface WebApiRequest {
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number>>;
  readonly ifModifiedSinceVersion?: number;
}

export interface WebApiAnswer {
  readonly status: 200 | 304;
  readonly headers: Headers;
  readonly body: unknown;
  readonly libraryVersion: number | null;
}

export interface WebApiClient {
  readonly getVersions: (
    request: WebApiRequest,
    pages: VersionPages,
  ) => Effect.Effect<WebApiAnswer, WebApiError | ReplicaStorageError>;
  readonly get: (
    request: WebApiRequest,
  ) => Effect.Effect<WebApiAnswer, WebApiError>;
}

function wholeSeconds(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  return Number.isInteger(seconds) && seconds >= 0 ? seconds : undefined;
}

export const makeWebApiClient = Effect.fnUntraced(function* ({
  apiKey,
  fetch,
  baseUrl = ZOTERO_API_BASE_URL,
  onWait,
  pauses,
}: WebApiClientOptions) {
  const permits = yield* Semaphore.make(MAX_CONCURRENT_REQUESTS);
  const endpoint = pauses?.endpoint ?? (yield* makeRequestPause);
  const credential = pauses?.credential ?? (yield* makeRequestPause);
  const rateDelay = yield* Ref.make({ position: 0, burst: 0 });
  const nextRateDelay = (burst: number) =>
    Ref.modify(rateDelay, (state) =>
      state.burst === burst
        ? [
            RATE_LIMIT_DELAYS_SECONDS[
              Math.min(state.position, RATE_LIMIT_DELAYS_SECONDS.length - 1)
            ],
            { position: state.position + 1, burst: burst + 1 },
          ]
        : [undefined, state],
    );

  const pause = (deadline: RequestPause, seconds: number) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.map(deadline.extend(now + seconds * 1000), (until) =>
        onWait?.(until),
      ),
    );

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

  type ReadBody<E> = (
    response: Response,
    path: string,
  ) => Promise<{ body: unknown } | { failure: E }>;
  const send = <E>(
    request: { url: string; path: string; headers: Record<string, string> },
    read: ReadBody<E>,
  ) =>
    permits.withPermit(
      Effect.andThen(
        waitWhilePaused,
        Effect.flatMap(Ref.get(rateDelay), ({ burst }) =>
          Effect.tryPromise({
            try: (signal) =>
              fetch(request.url, {
                method: "GET",
                headers: {
                  ...request.headers,
                  "Zotero-API-Key": Redacted.value(apiKey),
                },
                redirect: "error",
                signal,
              }).then(async (response) => {
                if (response.status !== 200) await response.body?.cancel();
                return {
                  response,
                  burst,
                  answer:
                    response.status === 200
                      ? await read(response, request.path)
                      : { body: null },
                };
              }),
            catch: (cause) =>
              WebApiNetworkError.make({
                message: `The request to ${request.path} failed (${Error.isError(cause) ? cause.name : typeof cause})`,
                path: request.path,
              }),
          }),
        ),
      ),
    );

  const getWith = Effect.fnUntraced(function* <E>(
    { path, query = {}, ifModifiedSinceVersion }: WebApiRequest,
    read: ReadBody<E>,
  ): Effect.fn.Return<WebApiAnswer, WebApiError | E> {
    const search = new URLSearchParams(
      Object.entries(query).map(([name, value]) => [name, String(value)]),
    ).toString();
    const target = search ? `${path}?${search}` : path;
    const headers: Record<string, string> = {
      "Zotero-API-Version": "3",
      "Zotero-Schema-Version": String(ZOTERO_VOCABULARY.version),
    };
    if (ifModifiedSinceVersion !== undefined)
      headers["If-Modified-Since-Version"] = String(ifModifiedSinceVersion);

    let throttledAttempts = 0;
    let transientAttempts = 0;
    const retryTransient = Effect.fnUntraced(function* (status: number | null) {
      transientAttempts += 1;
      if (transientAttempts >= MAX_TRANSIENT_ATTEMPTS) return false;
      const seconds =
        RATE_LIMIT_DELAYS_SECONDS[
          Math.min(transientAttempts - 1, RATE_LIMIT_DELAYS_SECONDS.length - 1)
        ]!;
      yield* Effect.logDebug(
        "A request to the Zotero Web API failed; it runs again",
      ).pipe(Effect.annotateLogs({ path, status, seconds }));
      yield* Effect.sleep(Duration.seconds(seconds));
      return true;
    });
    for (;;) {
      const sent = yield* send(
        { url: `${baseUrl}${target}`, path, headers },
        read,
      ).pipe(Effect.result);
      if (sent._tag === "Failure") {
        if (yield* retryTransient(null)) continue;
        return yield* sent.failure;
      }
      const { response, burst, answer } = sent.success;
      const backoff = wholeSeconds(response.headers.get("Backoff"));
      if (backoff !== undefined) {
        yield* Effect.logDebug("The Zotero Web API asked for a pause").pipe(
          Effect.annotateLogs({ path, seconds: backoff }),
        );
        yield* pause(endpoint, backoff);
      }
      const retryAfter = wholeSeconds(response.headers.get("Retry-After"));
      const throttled =
        response.status === 429 ||
        (response.status === 503 && retryAfter !== undefined);
      if (throttled) {
        throttledAttempts += 1;
        const seconds = retryAfter ?? (yield* nextRateDelay(burst));
        yield* Effect.logDebug(
          "The Zotero Web API limited the request rate",
        ).pipe(Effect.annotateLogs({ path, status: response.status, seconds }));
        if (seconds !== undefined)
          yield* pause(
            response.status === 429 ? credential : endpoint,
            seconds,
          );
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
      if (response.status !== 200 && response.status !== 304) {
        return yield* WebApiProtocolError.make({
          message: `The Zotero Web API answered ${response.status} to ${path}`,
          path,
          reason: "status",
          status: response.status,
        });
      }
      const versionHeader = response.headers.get("Last-Modified-Version");
      const libraryVersion =
        versionHeader === null ? null : Number(versionHeader);
      yield* Ref.update(rateDelay, ({ burst }) => ({ position: 0, burst }));
      if (response.status === 304) {
        return {
          status: 304,
          headers: response.headers,
          body: null,
          libraryVersion,
        };
      }
      if ("failure" in answer) return yield* Effect.fail(answer.failure);
      return {
        status: 200,
        headers: response.headers,
        body: answer.body,
        libraryVersion,
      };
    }
  });

  const get = (request: WebApiRequest) =>
    getWith<WebApiProtocolError>(request, async (response, path) => {
      const text = await response.text();
      try {
        return { body: JSON.parse(text) as unknown };
      } catch {
        return {
          failure: WebApiProtocolError.make({
            message: `The answer to ${path} is not JSON`,
            path,
            reason: "body",
          }),
        };
      }
    });
  const getVersions = (request: WebApiRequest, pages: VersionPages) =>
    getWith<WebApiProtocolError | ReplicaStorageError>(
      request,
      async (response, path) => {
        try {
          await readVersionPages(response, pages);
          return { body: null };
        } catch (cause) {
          if (isReplicaStorageError(cause)) return { failure: cause };
          if (!(cause instanceof SyntaxError || cause instanceof RangeError))
            throw cause;
          return {
            failure: WebApiProtocolError.make({
              message: `The answer to ${path} is not a supported version map: ${cause.message}`,
              path,
              reason: "body",
            }),
          };
        }
      },
    );
  return { get, getVersions } satisfies WebApiClient;
});
