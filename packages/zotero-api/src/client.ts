import { Effect, Predicate, Stream } from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { HttpApiClient } from "effect/http-api";

export const WEB_API_ORIGIN = "https://api.zotero.org";

export const localOrigin = (port: number) => `http://127.0.0.1:${port}`;

const API_KEY_HEADER = "zotero-api-key";

export const makeClient = <
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
>(
  api: HttpApi.HttpApi<ApiId, Groups>,
  options: {
    readonly baseUrl: string;
    readonly transformClient?: (
      client: HttpClient.HttpClient,
    ) => HttpClient.HttpClient;
  },
) =>
  HttpApiClient.make(api, {
    baseUrl: options.baseUrl,
    transformClient: (client) =>
      HttpClient.transformResponse(
        HttpClient.mapRequest(
          options.transformClient?.(client) ?? client,
          HttpClientRequest.setHeader("Zotero-API-Version", "3"),
        ),
        (response) =>
          response.pipe(
            Effect.mapError(withoutApiKey),
            Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          ),
      ),
    transformResponse: keylessDecode,
  });

const keylessDecode = <A, E, R>(decoded: Effect.Effect<A, E, R>) =>
  Effect.mapBoth(decoded, {
    onFailure: withoutApiKey,
    onSuccess: keylessBody,
  });

/**
 * A failed request keeps the request it sent, and the Zotero-API-Key header of
 * that request holds the key as plain text. Each error leaves the client with a
 * copy of its request, and of its response, without that header.
 */
function withoutApiKey<E>(error: E): E {
  if (!HttpClientError.isHttpClientError(error)) return error;
  const { reason } = error;
  if (reason.request.headers[API_KEY_HEADER] === undefined) return error;
  const request = HttpClientRequest.removeHeader(
    reason.request,
    API_KEY_HEADER,
  );
  const props = {
    request,
    ...(reason.cause !== undefined && { cause: reason.cause }),
    ...(reason.description !== undefined && {
      description: reason.description,
    }),
  };
  const answered = (response: HttpClientResponse.HttpClientResponse) => ({
    ...props,
    response: HttpClientResponse.fromWeb(
      request,
      new Response(null, {
        status: response.status,
        headers: response.headers,
      }),
    ),
  });
  switch (reason._tag) {
    case "TransportError":
      return keyless(new HttpClientError.TransportError(props));
    case "EncodeError":
      return keyless(new HttpClientError.EncodeError(props));
    case "InvalidUrlError":
      return keyless(new HttpClientError.InvalidUrlError(props));
    case "StatusCodeError":
      return keyless(
        new HttpClientError.StatusCodeError(answered(reason.response)),
      );
    case "DecodeError":
      return keyless(
        new HttpClientError.DecodeError(answered(reason.response)),
      );
    case "EmptyBodyError":
      return keyless(
        new HttpClientError.EmptyBodyError(answered(reason.response)),
      );
  }
  function keyless(next: HttpClientError.HttpClientError["reason"]): E {
    return new HttpClientError.HttpClientError({ reason: next }) as E;
  }
}

/** A streamed body fails after the call has answered, so its errors map too. */
function keylessBody<A>(value: A): A {
  if (Stream.isStream(value)) return Stream.mapError(value, withoutApiKey) as A;
  if (Predicate.hasProperty(value, "body") && Stream.isStream(value.body))
    return { ...value, body: Stream.mapError(value.body, withoutApiKey) };
  return value;
}
