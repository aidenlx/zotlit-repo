import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Fiber, Redacted } from "effect";
import { HttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { InvalidRequest, RateLimited } from "@zotlit/cloud-contract";

import { makeAccountApi } from "./api.ts";
import { makePdfTexts } from "./pdf-text.ts";

import { fetchCloud } from "#__fixtures__/fetch-cloud.ts";
import {
  answers,
  SCRIPTED_CLOUD,
  scriptedCloud,
} from "#__fixtures__/scripted-cloud.ts";

const pdfTextsOver = (http: HttpClient.HttpClient) =>
  Effect.map(
    makeAccountApi({
      http,
      clientVersion: "2.3.0",
      access: Effect.succeed({
        token: Redacted.make("access"),
        apiOrigin: SCRIPTED_CLOUD.apiOrigin,
      }),
    }),
    ({ pdfText }) => makePdfTexts(pdfText, (request) => request),
  );

describe("a call for the text of PDFs", () => {
  it.effect(
    "tells a search with no word to find from too many calls, which have a time to try again",
    () =>
      Effect.gen(function* () {
        const cloud = scriptedCloud();
        const pdfText = yield* pdfTextsOver(cloud.client);

        cloud.script.me = answers.problem(
          InvalidRequest,
          InvalidRequest.make({}),
          { "request-id": "req_search" },
        );
        const noWord = yield* Effect.flip(
          pdfText.search({ search: "year:2024" }),
        );
        cloud.script.me = answers.problem(RateLimited, RateLimited.make({}), {
          "retry-after": "581",
        });
        const tooMany = yield* Effect.flip(pdfText.start);

        assert.deepInclude(noWord, {
          _tag: "PdfTextRefused",
          code: "invalid_request",
          requestId: "req_search",
        });
        assert.strictEqual(tooMany._tag, "AccountRefused");
        assert.deepInclude(
          tooMany._tag === "AccountRefused" && tooMany.refusal,
          {
            kind: "limit",
            retryAt: 581_000,
          },
        );
      }),
  );

  it.effect("waits longer than the 60 s of a deletion in ZotLit Cloud", () =>
    Effect.gen(function* () {
      const cloud = fetchCloud();
      const sent = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<Response>();
      cloud.script.me = () => {
        sent.resolve();
        return answer.promise;
      };
      const { remove } = yield* Effect.flatMap(HttpClient.HttpClient, (http) =>
        pdfTextsOver(http),
      ).pipe(Effect.provide(cloud.layer));

      const removing = yield* Effect.forkChild(remove);
      yield* Effect.promise(() => sent.promise);
      yield* TestClock.adjust(Duration.seconds(61));
      answer.resolve(
        Response.json({ object: "pdf_text", status: "off", sync: null }),
      );
      const removed = yield* Fiber.join(removing);

      assert.strictEqual(removed.status, "off");
    }),
  );
});
