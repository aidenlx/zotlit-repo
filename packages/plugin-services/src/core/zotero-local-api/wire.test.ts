import { Effect, Result } from "effect";
import { HttpClientError } from "effect/http";
import { expect, it } from "vitest";

import { layerFakeFetch } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { localOrigin, makeClient, ZoteroLocalApi } from "@zotlit/zotero-api";

import type { LocalApiFailure } from "./wire.ts";
import { failureOf, readCreateResult } from "./wire.ts";

import {
  createAccepted,
  createRefused,
  notFound,
  patchedItemGone,
  serverChanged,
  staleVersion,
  staleVersionPatch,
  writeTokenUsed,
} from "#obsidian/zotero-local-api/__fixtures__.ts";

const containing = (text: string): unknown => expect.stringContaining(text);

const EXPECTED = { parentKey: "RGRPDF24", type: "highlight" } as const;

const MADE = {
  key: "MADE2345",
  version: 42,
  type: "highlight",
  text: "Identify Your Message",
  color: "#2ea8e5",
  pageLabel: "1",
  sortIndex: "00000|002041|00170",
  position: { pageIndex: 0, rects: [[265.833, 611.202, 374.503, 620.019]] },
};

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

async function created(answer: Response) {
  const decoded = await Effect.runPromise(
    answering(answer).pipe(
      Effect.flatMap((client) =>
        client.localWrite.createItems({
          params: { libraryType: "users", libraryID: 0 },
          headers: { ...ASKING, "zotero-write-token": "0123456789abcdef" },
          payload: [],
        }),
      ),
      Effect.result,
    ),
  );
  if (Result.isSuccess(decoded)) {
    return readCreateResult(
      { version: 4, created: decoded.success.body },
      EXPECTED,
    );
  }
  if (HttpClientError.isHttpClientError(decoded.failure)) throw decoded.failure;
  return { failure: failureOf(decoded.failure, "create result") };
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      "Content-Type": "application/json",
      "Last-Modified-Version": "4",
    },
  });
}

it("answers the complete Annotation Zotero created", async () => {
  const result = await created(createAccepted(MADE));

  expect(result).toMatchObject({
    value: {
      key: "MADE2345",
      parentKey: "RGRPDF24",
      type: "highlight",
      color: "#2ea8e5",
      version: 42,
    },
  });
});

it("fails the create on any entry Zotero refused, even under a 200", async () => {
  const result = await created(
    createRefused(400, "Invalid annotationSortIndex"),
  );

  expect(result).toEqual({
    failure: {
      kind: "invalid-response",
      issue: "create refused: 400 Invalid annotationSortIndex",
    },
  });
});

it("refuses an answer whose key is not the one it says it created", async () => {
  const mismatched = json({
    successful: {
      0: {
        key: "OTHR2345",
        data: {
          key: "OTHR2345",
          parentItem: "RGRPDF24",
          annotationType: "highlight",
        },
      },
    },
    success: { 0: "MADE2345" },
    failed: {},
  });

  expect(await created(mismatched)).toMatchObject({
    failure: { kind: "invalid-response" },
  });
});

it("refuses an answer whose key is not a Zotero key", async () => {
  const result = await created(createAccepted({ ...MADE, key: "MOOD2345" }));

  expect(result).toMatchObject({ failure: { kind: "invalid-response" } });
});

it("refuses an answer that hangs the Annotation from another Attachment", async () => {
  const result = await created(
    createAccepted(MADE, { parentItem: "OTHERPDF" }),
  );

  expect(result).toMatchObject({
    failure: {
      kind: "invalid-response",
      issue: containing("OTHERPDF"),
    },
  });
});

it("refuses an answer of another type than the one asked for", async () => {
  const result = await created(createAccepted({ ...MADE, type: "underline" }));

  expect(result).toMatchObject({
    failure: {
      kind: "invalid-response",
      issue: containing("underline"),
    },
  });
});

it("refuses an answer with an Annotation type this client does not know", async () => {
  const result = await created(createAccepted({ ...MADE, type: "sticker" }));

  expect(result).toMatchObject({
    failure: {
      kind: "invalid-response",
      issue: containing("annotation type sticker"),
    },
  });
});

it("refuses an answer that named no object at all", async () => {
  const empty = json({ successful: {}, success: {}, failed: {} });

  expect(await created(empty)).toEqual({
    failure: { kind: "invalid-response", issue: "create answered no object" },
  });
});

it("names the field when the answer is not the shape this client reads", async () => {
  expect(await created(json({}))).toMatchObject({
    failure: {
      kind: "invalid-response",
      issue: containing("create result:"),
    },
  });
});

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

it("classifies each 412 by its body: a server, a spent token, a moved object", async () => {
  expect(await classify(serverChanged())).toEqual({ kind: "server-changed" });
  expect(await classify(writeTokenUsed())).toEqual({
    kind: "write-token-used",
  });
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
