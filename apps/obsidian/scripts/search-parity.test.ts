import { Context, Effect, Layer } from "effect";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webkit } from "playwright-core";
import { afterAll, describe, expect, it } from "vitest";

import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { matchRuleSeed } from "@zotlit/zotero-reads/__fixtures__/match-rules.ts";
import {
  PARITY_PAPERS,
  PARITY_QUERIES,
} from "@zotlit/zotero-reads/__fixtures__/parity-library.ts";
import {
  nodeWebApiSource,
  seededApi,
} from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import {
  ItemSearch,
  layerFullTextItemSearch,
} from "@zotlit/zotero-reads/worker/item-search.ts";

import {
  compareAnswers,
  pageExpression,
  passFiles,
  servePass,
} from "./__fixtures__/search-pass/host.ts";
import type { PassAnswers } from "./__fixtures__/search-pass/pass.ts";

const LIBRARY = hostLibrary();
const WEBKIT = existsSync(webkit.executablePath());
const WEBKIT_REQUIRED = process.env.ZOTLIT_TEST_WEBKIT === "required";
const ACCOUNT = { userID: 42, username: "reader" } as const;
const QUERIES = PARITY_QUERIES.map((q) => ({ q, class: "parity" }));

const replicas = mkdtempSync(join(tmpdir(), "zotlit-webkit-parity-"));
afterAll(() => rmSync(replicas, { recursive: true, force: true }));

const nativeAnswers = Effect.gen(function* () {
  const seeded = seededApi(matchRuleSeed(PARITY_PAPERS), ACCOUNT);
  const context = yield* Layer.build(
    Layer.provideMerge(
      layerFullTextItemSearch({ slipTerms: 8, tokenizerVersion: 1 }),
      nodeWebApiSource(seeded, {
        directory: mkdtempSync(join(replicas, "node-")),
        searchTokenizer: { library: LIBRARY!, version: 1 },
      }),
    ),
  );
  yield* Context.get(context, Connection).refresh;
  const answers: PassAnswers[number][] = [];
  for (const q of PARITY_QUERIES)
    answers.push({
      q,
      hits: (yield* Context.get(context, ItemSearch).search({
        libraryIDs: [1],
        query: q,
        limit: 50,
      })).map((hit) => [hit.item.key, hit.matches] as const),
    });
  return answers;
});

const skipped = WEBKIT_REQUIRED
  ? ""
  : LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : !WEBKIT
      ? " (skipped: no WebKit; run pnpm --filter @zotlit/obsidian exec playwright-core install webkit)"
      : "";

describe.skipIf(skipped !== "")(
  `the full-text index on the SQLite Engine in WebKit${skipped}`,
  () => {
    it("gives the result lists and title highlights of node:sqlite for each query", async () => {
      await Effect.runPromise(
        Effect.gen(function* () {
          expect(
            LIBRARY,
            `packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch}`,
          ).not.toBeNull();
          const reference = yield* nativeAnswers;
          const seeded = seededApi(matchRuleSeed(PARITY_PAPERS), ACCOUNT);
          const files = {
            ...(yield* Effect.promise(() => passFiles())),
            "queries.json": JSON.stringify(QUERIES),
          };
          const server = yield* Effect.acquireRelease(
            Effect.promise(() =>
              servePass({
                host: "127.0.0.1",
                api: seeded.api,
                files,
                mutate: () => undefined,
              }),
            ),
            (served) => Effect.promise(() => served.close()),
          );
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => webkit.launch()),
            (launched) => Effect.promise(() => launched.close()),
          );
          const page = yield* Effect.promise(() => browser.newPage());
          yield* Effect.promise(() => page.goto(`${server.base}_/page.html`));
          const summary = yield* Effect.promise(() =>
            page.evaluate(
              pageExpression(server.base, {
                key: seeded.key,
                userID: ACCOUNT.userID,
                storage: "memory",
                poolDirectory: "/zotlit/webkit-parity",
                update: 0,
              }),
            ),
          );
          const result = server.result();
          expect(result, JSON.stringify(summary)).not.toBeNull();
          expect(result!.summary.failure).toBeNull();
          expect(result!.summary.userAgent).toContain("AppleWebKit");
          expect(result!.summary.userAgent).not.toContain("Chrome");
          expect(reference.some(({ hits }) => hits.length > 10)).toBe(true);
          expect(compareAnswers(result!.answers, reference)).toMatchObject({
            queries: PARITY_QUERIES.length,
            missing: 0,
            differ: 0,
          });
        }).pipe(Effect.scoped),
      );
    }, 180_000);
  },
);
