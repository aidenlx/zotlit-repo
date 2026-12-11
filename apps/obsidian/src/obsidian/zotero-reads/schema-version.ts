import { Effect } from "effect";
import { HttpClient, HttpClientError } from "effect/http";

import type { RequestUrl } from "@zotlit/obsidian-kit/http-client.ts";
import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import { SchemaVersionUnread } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { makeClient, ZoteroWebApi } from "@zotlit/zotero-api";

export const readServerSchemaVersion = (
  send: RequestUrl,
  baseUrl: string,
): Effect.Effect<number | null, SchemaVersionUnread> =>
  makeClient(ZoteroWebApi, { baseUrl }).pipe(
    Effect.flatMap(({ webApi }) => webApi.itemTypes({})),
    Effect.map((answer) => answer.headers["zotero-schema-version"]),
    Effect.catch((error) =>
      HttpClientError.isHttpClientError(error) &&
      error.reason._tag === "TransportError"
        ? Effect.fail(
            SchemaVersionUnread.make({
              message: "Could not read the schema version of the Zotero server",
              cause: error.reason.cause,
            }),
          )
        : Effect.logDebug(
            "The Zotero server gave no usable schema version",
          ).pipe(
            Effect.annotateLogs({ error: error.message }),
            Effect.as(null),
          ),
    ),
    Effect.provideService(HttpClient.HttpClient, requestUrlHttpClient(send)),
  );
