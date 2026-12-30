import { Effect, Redacted } from "effect";
import type { HttpClientResponse } from "effect/http";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { WebApiAccess } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { makeClient, ZoteroWebApi } from "@zotlit/zotero-api";

export const annotationClient = (
  { baseUrl, apiKey }: WebApiAccess,
  onResponse: (response: HttpClientResponse.HttpClientResponse) => void,
) =>
  makeClient(ZoteroWebApi, {
    baseUrl,
    transformClient: (client) =>
      client.pipe(
        HttpClient.mapRequest(
          HttpClientRequest.setHeader("Zotero-API-Key", Redacted.value(apiKey)),
        ),
        HttpClient.tap((response) => Effect.sync(() => onResponse(response))),
      ),
  });

export type AnnotationClient = Effect.Success<
  ReturnType<typeof annotationClient>
>;
