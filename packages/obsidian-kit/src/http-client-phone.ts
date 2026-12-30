import { Effect, Layer, Option, Predicate } from "effect";
import type { HttpClientRequest } from "effect/http";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientResponse,
} from "effect/http";

import { bytesOfBase64 } from "@zotlit/plugin-kernel/worker/embedded-text.ts";
import {
  sentHeaders,
  webResponse,
} from "@zotlit/plugin-kernel/worker/web-response.ts";

import { requestUrlHttpClient, transportError } from "./http-client.ts";
import type { AppPage, NativeHttp, NativeHttpAnswer } from "./platform.ts";
import { Platform } from "./platform.ts";

export const SILENCE_LIMIT_MS = 60_000;

/**
 * The plugin parses each JSON answer, so its text is written again: the values
 * are the server's, the bytes are not. Android gives the body of an error as
 * text and breaks the lines of base64.
 */
function bodyOf({ data, error }: NativeHttpAnswer, headers: Headers): BodyInit {
  if (typeof data !== "string") return JSON.stringify(data);
  const isText =
    error || headers.get("content-type")?.includes("application/json");
  return isText ? data : bytesOfBase64(data);
}

function textOf(
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<string | undefined, HttpClientError.HttpClientError> {
  const { body } = request;
  if (body._tag === "Empty") return Effect.undefined;
  if (body._tag === "Uint8Array")
    return Effect.succeed(new TextDecoder().decode(body.body));
  return Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.EncodeError({
        request,
        description: `CapacitorHttp cannot send a ${body._tag} body`,
      }),
    }),
  );
}

/** Android gives this in place of the status of a `HEAD` answered 400 or above. */
const isRefusedHead = (error: HttpClientError.HttpClientError) =>
  error.reason.request.method === "HEAD" &&
  Predicate.hasProperty(error.reason.cause, "code") &&
  error.reason.cause.code === "FileNotFoundException";

/**
 * Uses the HTTP stack of the phone, which has no CORS restrictions. It has no
 * cancel: an interruption ends the wait, and the time limit ends a silent transfer.
 * On Android it follows a redirect only for a caller that gives `RequestInit`
 * the value `follow`, as some requests carry the Zotero key. iOS follows each
 * redirect, as `requestUrl` does: there, a request that does not follow one
 * opens a connection of its own, which costs about 0.6 s.
 */
function capacitorHttpClient(native: NativeHttp): HttpClient.HttpClient {
  return HttpClient.make(
    Effect.fnUntraced(function* (request, url) {
      const data = yield* textOf(request);
      const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
      const followsRedirect =
        Platform.isIosApp || Option.getOrUndefined(init)?.redirect === "follow";
      const send = (method: string, headers: Record<string, string>) =>
        Effect.tryPromise({
          try: async () => {
            const answer = await native.request({
              url: url.href,
              method,
              headers,
              ...(data !== undefined && { data }),
              responseType: "arraybuffer",
              disableRedirects: !followsRedirect,
              connectTimeout: SILENCE_LIMIT_MS,
              readTimeout: SILENCE_LIMIT_MS,
            });
            return HttpClientResponse.fromWeb(
              request,
              webResponse(
                answer.status,
                answer.headers,
                bodyOf(answer, new Headers(answer.headers)),
              ),
            );
          },
          catch: (cause) => transportError(request, cause),
        });
      const headers = sentHeaders(request);
      return yield* send(request.method, headers).pipe(
        Effect.catchIf(isRefusedHead, (refused) =>
          Effect.filterOrFail(
            send("GET", { ...headers, range: "bytes=0-0" }),
            ({ status }) => status >= 400,
            () => refused,
          ),
        ),
      );
    }),
  );
}

export const layerPhoneHttpClient: Layer.Layer<HttpClient.HttpClient> =
  Layer.sync(HttpClient.HttpClient, () => {
    const native = Platform.nativeHttp(window as AppPage);
    return native ? capacitorHttpClient(native) : requestUrlHttpClient();
  });
