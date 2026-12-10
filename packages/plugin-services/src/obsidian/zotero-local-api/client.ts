import { Effect, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import { localOrigin, makeClient, ZoteroLocalApi } from "@zotlit/zotero-api";

export const localApiClientAt = (
  http: ZoteroHttp["Service"],
  port: number,
  apiKey: Redacted.Redacted<string> | undefined,
) =>
  makeClient(ZoteroLocalApi, {
    baseUrl: localOrigin(port),
    transformClient: (client) =>
      HttpClient.mapRequest(
        client,
        HttpClientRequest.setHeaders({
          "Cache-Control": "no-cache",
          ...(apiKey !== undefined && {
            "Zotero-API-Key": Redacted.value(apiKey),
          }),
        }),
      ),
  }).pipe(Effect.provideService(HttpClient.HttpClient, http));

export type LocalApiClient = Effect.Success<
  ReturnType<typeof localApiClientAt>
>;
