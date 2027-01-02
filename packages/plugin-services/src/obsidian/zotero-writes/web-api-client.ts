import type { WebApiAccess } from "#core/attachment-file/zotero-storage.ts";
import { Effect, Redacted } from "effect";
import type { HttpClientResponse } from "effect/http";
import { HttpClient, HttpClientRequest } from "effect/http";

import { makeClient, ZoteroWebApi } from "@zotlit/zotero-api";
import { ZOTERO_SCHEMA_VERSION } from "@zotlit/zotero-types/vocabulary";

export const webApiClient = (
  { baseUrl, apiKey }: WebApiAccess,
  onResponse: (response: HttpClientResponse.HttpClientResponse) => void,
) =>
  makeClient(ZoteroWebApi, {
    baseUrl,
    transformClient: (client) =>
      client.pipe(
        HttpClient.mapRequest(
          HttpClientRequest.setHeaders({
            "Zotero-API-Key": Redacted.value(apiKey),
            // zotero.org hides `lastRead` from an Android that names no version.
            "Zotero-Schema-Version": String(ZOTERO_SCHEMA_VERSION),
          }),
        ),
        HttpClient.tap((response) => Effect.sync(() => onResponse(response))),
      ),
  });

export type WebApiClient = Effect.Success<ReturnType<typeof webApiClient>>;
