import { Effect } from "effect";
import type { HttpClient } from "effect/http";
import { HttpClientError } from "effect/http";

import { SchemaVersionUnread } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { makeClient, ZoteroWebApi } from "@zotlit/zotero-api";

export const readServerSchemaVersion = (
  baseUrl: string,
): Effect.Effect<number | null, SchemaVersionUnread, HttpClient.HttpClient> =>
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
  );
