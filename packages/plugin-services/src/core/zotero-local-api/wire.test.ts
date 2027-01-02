import { Effect } from "effect";
import { HttpClientError } from "effect/http";
import { expect, it } from "vitest";

import { layerFakeFetch } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { localOrigin, makeClient, ZoteroLocalApi } from "@zotlit/zotero-api";

import type { LocalApiFailure } from "./wire.ts";
import { failureOf } from "./wire.ts";

import {
  noEndpoint,
  notFound,
  serverChanged,
  staleVersion,
} from "#obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

const ITEM = {
  libraryType: "users",
  libraryID: 0,
  itemKey: "MADE2345",
} as const;

const ASKING = { "zotero-server-id": "XmplSrv00Id1" };

function answering(answer: Response) {
  return makeClient(ZoteroLocalApi, { baseUrl: localOrigin(23119) }).pipe(
    Effect.provide(layerFakeFetch(() => Promise.resolve(answer))),
  );
}

async function classify(answer: Response): Promise<LocalApiFailure> {
  const refused = await Effect.runPromise(
    answering(answer).pipe(
      Effect.flatMap((client) =>
        client.localWrite.deleteItem({
          params: ITEM,
          headers: { ...ASKING, "if-unmodified-since-version": 4 },
        }),
      ),
      Effect.flip,
    ),
  );
  if (HttpClientError.isHttpClientError(refused)) throw refused;
  return failureOf(refused, "write");
}

it("classifies each 412 by its body: a server, a moved object", async () => {
  expect(await classify(serverChanged())).toEqual({ kind: "server-changed" });
  expect(await classify(staleVersion())).toEqual({ kind: "conflict" });
});

it("classifies each 404 by its body: a gone object, a Zotero without the endpoint", async () => {
  expect(await classify(notFound())).toEqual({ kind: "not-found" });
  expect(await classify(noEndpoint())).toEqual({ kind: "incompatible-zotero" });
});
