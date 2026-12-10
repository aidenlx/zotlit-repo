import { Context, Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

export const ZOTERO_ALLOWED_REQUEST: Readonly<Record<string, string>> = {
  "Zotero-Allowed-Request": "1",
};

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

/**
 * An aborted request may have reached Zotero, so the caller cannot infer whether
 * it took effect.
 */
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
