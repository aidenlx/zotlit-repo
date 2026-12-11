import { Effect, Layer, Option } from "effect";
import type { HttpClientRequest } from "effect/http";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { requestUrl } from "obsidian";

import {
  sentHeaders,
  webResponse,
} from "@zotlit/plugin-kernel/worker/web-response.ts";

export type RequestUrl = (
  request: RequestUrlParam,
) => Promise<RequestUrlResponse>;

/**
 * Uses Obsidian's request stack, which has no CORS restrictions. Obsidian's
 * request has no abort signal, so an interruption ends the wait while the
 * transfer can continue.
 */
export function requestUrlHttpClient(
  send: RequestUrl = requestUrl,
): HttpClient.HttpClient {
  return HttpClient.make((request, url) =>
    Effect.flatMap(requestBody(request), (body) =>
      Effect.tryPromise({
        try: async () => {
          const response = await send({
            url: url.href,
            method: request.method,
            headers: sentHeaders(request),
            body: Option.getOrUndefined(body),
            throw: false,
          });
          return HttpClientResponse.fromWeb(
            request,
            webResponse(
              response.status,
              response.headers,
              response.arrayBuffer,
            ),
          );
        },
        catch: (cause) => transportError(request, cause),
      }),
    ),
  );
}

export const layerRequestUrlHttpClient: Layer.Layer<HttpClient.HttpClient> =
  Layer.sync(HttpClient.HttpClient, () => requestUrlHttpClient());

function requestBody(
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<
  Option.Option<string | ArrayBuffer>,
  HttpClientError.HttpClientError
> {
  const { body } = request;
  switch (body._tag) {
    case "Empty":
      return Effect.succeedNone;
    case "Uint8Array":
      return Effect.succeedSome(new Uint8Array(body.body).buffer);
    case "Raw":
      if (typeof body.body === "string") return Effect.succeedSome(body.body);
      break;
    case "FormData":
    case "Stream":
      break;
  }
  return Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.EncodeError({
        request,
        description: `requestUrl cannot send a ${body._tag} body`,
      }),
    }),
  );
}

function transportError(
  request: HttpClientRequest.HttpClientRequest,
  cause: unknown,
): HttpClientError.HttpClientError {
  return new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, cause }),
  });
}
