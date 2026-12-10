import type { EffectBridge } from "#effect-bridge.ts";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import type { HttpClientError, HttpMethod } from "effect/http";
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http";

import { AbortError } from "#abort-error.ts";

export const ZOTERO_ALLOWED_REQUEST: Readonly<Record<string, string>> = {
  "Zotero-Allowed-Request": "1",
};

export function zoteroOrigin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export class ZoteroHttp extends Context.Service<
  ZoteroHttp,
  HttpClient.HttpClient
>()("zotlit/zotero-http/ZoteroHttp") {}

export function withZoteroHeaders(
  client: HttpClient.HttpClient,
): HttpClient.HttpClient {
  return HttpClient.mapRequest(
    client,
    HttpClientRequest.setHeaders(ZOTERO_ALLOWED_REQUEST),
  );
}

export const layerZoteroHttp: Layer.Layer<
  ZoteroHttp,
  never,
  HttpClient.HttpClient
> = Layer.effect(
  ZoteroHttp,
  Effect.map(HttpClient.HttpClient, (client) => withZoteroHeaders(client)),
);

export interface ZoteroRequest {
  readonly port: number;
  readonly path: string;
  readonly method?: ZoteroMethod;
  readonly headers?: Readonly<Record<string, string>>;
  readonly apiKey?: Redacted.Redacted<string>;
  readonly body?: string;
}

export type ZoteroMethod = HttpMethod.HttpMethod;

/**
 * A failed exchange with Zotero. It keeps the kind, the message and the cause
 * of the `HttpClientError`, and leaves out its request and response: the
 * request holds the write key in a header.
 */
export class ZoteroHttpError extends Schema.TaggedError<
  ZoteroHttpError,
  { readonly brand: unique symbol }
>()("ZoteroHttpError", {
  kind: Schema.Literals([
    "EncodeError",
    "DecodeError",
    "TransportError",
    "InvalidUrlError",
    "StatusCodeError",
    "EmptyBodyError",
  ]),
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

function withoutRequest({
  reason,
}: HttpClientError.HttpClientError): ZoteroHttpError {
  return ZoteroHttpError.make({
    kind: reason._tag,
    message: reason.message,
    ...(reason.cause === undefined ? {} : { cause: reason.cause }),
  });
}

export interface ZoteroAnswer {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

export function exchangeWithZotero(
  http: ZoteroHttp["Service"],
  { port, path, method = "GET", headers = {}, apiKey, body }: ZoteroRequest,
): Effect.Effect<ZoteroAnswer, ZoteroHttpError> {
  const request = HttpClientRequest.make(method)(
    `${zoteroOrigin(port)}${path}`,
    {
      body:
        body === undefined
          ? undefined
          : HttpBody.raw(body, {
              contentLength: new TextEncoder().encode(body).byteLength,
            }),
    },
  ).pipe(
    HttpClientRequest.setHeaders(
      apiKey === undefined
        ? headers
        : { ...headers, "Zotero-API-Key": Redacted.value(apiKey) },
    ),
  );
  return Effect.flatMap(http.execute(request), (response) =>
    Effect.map(response.text, (text) => ({
      status: response.status,
      headers: new Headers(response.headers),
      text,
    })),
  ).pipe(Effect.mapError((error) => withoutRequest(error)));
}

export type ZoteroRunner = Pick<EffectBridge, "runPromiseExit">;

export async function sendToZotero(
  runner: ZoteroRunner,
  http: ZoteroHttp["Service"],
  { signal, ...request }: ZoteroRequest & { readonly signal?: AbortSignal },
): Promise<ZoteroAnswer> {
  const exit = await runner.runPromiseExit(exchangeWithZotero(http, request), {
    signal,
  });
  if (Exit.isSuccess(exit)) return exit.value;
  if (signal?.aborted) throw new AbortError();
  const error = Option.getOrElse(Exit.findErrorOption(exit), () =>
    Cause.squash(exit.cause),
  );
  if (isTransportAbort(error)) throw new AbortError();
  throw new TypeError("fetch failed", { cause: error });
}

export function isTransportAbort(error: unknown): boolean {
  const cause =
    typeof error === "object" && error !== null && "cause" in error
      ? error.cause
      : undefined;
  return isAbort(error) || isAbort(cause);
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
