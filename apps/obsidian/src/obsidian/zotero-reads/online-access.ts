import { Effect, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { RequestUrl } from "@zotlit/obsidian-kit/http-client.ts";
import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import type { WebApiAccess } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import type { OnlineAccess } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import {
  onlineAccessOf,
  OnlineAccessUnread,
} from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import type { GroupRoles } from "@zotlit/zotero-api";
import { makeClient, ZoteroWebApi } from "@zotlit/zotero-api";

const GROUPS_PER_REQUEST = 100;

export const readOnlineAccess = (
  send: RequestUrl,
  { apiKey, baseUrl }: WebApiAccess,
): Effect.Effect<OnlineAccess | "key-refused", OnlineAccessUnread> =>
  Effect.gen(function* () {
    const { webApi } = yield* makeClient(ZoteroWebApi, {
      baseUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.setHeader("Zotero-API-Key", Redacted.value(apiKey)),
      ),
    });
    const key = yield* webApi.currentKey({});
    const memberOf: GroupRoles[] = [];
    let total = key.access.groups === undefined ? 0 : Infinity;
    while (memberOf.length < total) {
      const { body, headers } = yield* webApi.groupRoles({
        params: { userID: key.userID },
        query: {
          format: "json",
          limit: GROUPS_PER_REQUEST,
          start: memberOf.length,
        },
      });
      if (body.length === 0) break;
      memberOf.push(...body);
      total = headers["total-results"];
    }
    return onlineAccessOf(key, memberOf);
  }).pipe(
    Effect.catchTag("Forbidden", () => Effect.succeed("key-refused" as const)),
    Effect.mapError((error) =>
      OnlineAccessUnread.make({
        message: "Could not read what ZotLit may do in Zotero",
        cause: error,
      }),
    ),
    Effect.provideService(HttpClient.HttpClient, requestUrlHttpClient(send)),
  );
