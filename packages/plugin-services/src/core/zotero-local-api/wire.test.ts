import { Effect } from "effect";
import { HttpClientError } from "effect/http";
import { expect, it } from "vitest";

import { layerFakeFetch } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { localOrigin, makeClient, ZoteroLocalApi } from "@zotlit/zotero-api";

import type { LocalApiFailure } from "./wire.ts";
import { failureOf } from "./wire.ts";

import {
  notFound,
  patchedItemGone,
  serverChanged,
  staleVersion,
  staleVersionPatch,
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

async function classify(
  answer: Response,
  endpoint: "updateItem" | "deleteItem" = "updateItem",
): Promise<LocalApiFailure> {
  const refused = await Effect.runPromise(
    answering(answer).pipe(
      Effect.flatMap((client) =>
        endpoint === "updateItem"
          ? client.localWrite.updateItem({
              params: ITEM,
              headers: ASKING,
              payload: { version: 4 },
            })
          : client.localWrite.deleteItem({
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
  expect(await classify(staleVersionPatch())).toEqual({ kind: "conflict" });
});

it("classifies a 404 as the object being gone, not as an unreadable answer", async () => {
  expect(await classify(notFound(), "deleteItem")).toEqual({
    kind: "not-found",
  });
});

it("classifies the 400 of a PATCH to an item Zotero erased as the object being gone", async () => {
  expect(await classify(patchedItemGone())).toEqual({ kind: "not-found" });
});
