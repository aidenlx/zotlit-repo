import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HttpClient } from "effect/http";

import {
  fakeHttpClient,
  FakeZoteroApi,
} from "@zotlit/web-library/fake-zotero-api";

import { readServerSchemaVersion } from "./schema-version.ts";

const BASE = "http://zotero-api.test";

const readFrom = (api: Parameters<typeof fakeHttpClient>[0], baseUrl = BASE) =>
  readServerSchemaVersion(baseUrl).pipe(
    Effect.provideService(HttpClient.HttpClient, fakeHttpClient(api)),
  );

it.effect(
  "reads the schema version of the Zotero server with one key-free HEAD request",
  () =>
    Effect.gen(function* () {
      const api = new FakeZoteroApi({
        userID: 42,
        username: "reader",
        baseUrl: BASE,
      });
      api.schemaVersion = 99;
      const serverSchemaVersion = yield* readFrom(api);
      expect(serverSchemaVersion).toBe(99);
      expect(api.requests).toMatchObject([
        { method: "HEAD", path: "/itemTypes", key: "absent" },
      ]);
    }),
);

it.effect("reads no schema version from an answer that is not a success", () =>
  Effect.gen(function* () {
    const api = new FakeZoteroApi({
      userID: 42,
      username: "reader",
      baseUrl: BASE,
    });
    api.schemaVersion = 99;
    const serverSchemaVersion = yield* readFrom(api, `${BASE}/missing`);
    expect(serverSchemaVersion).toBeNull();
    expect(api.requests.map((request) => request.status)).toEqual([404]);
  }),
);

it.effect(
  "fails with SchemaVersionUnread when the request cannot reach the server",
  () =>
    Effect.gen(function* () {
      const offline = new TypeError("net::ERR_INTERNET_DISCONNECTED");
      const error = yield* Effect.flip(
        readFrom({ handle: () => Promise.reject(offline) }),
      );
      expect(error).toMatchObject({
        _tag: "SchemaVersionUnread",
        cause: offline,
      });
    }),
);
