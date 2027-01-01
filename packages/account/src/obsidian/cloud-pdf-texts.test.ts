import type { Account } from "#core/account.ts";
import type { AccountPdfTexts } from "#core/pdf-text.ts";
import { assert, it } from "@effect/vitest";
import { Effect, Redacted, Stream } from "effect";

import type { ErrorCode } from "@zotlit/cloud-contract";
import { AttachmentKey, MAX_PDF_TEXT_HOLDERS } from "@zotlit/cloud-contract";
import { CLOUD_PAGES_OF_PDF } from "@zotlit/item-query/cloud-pages";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { cloudPdfTextCalls } from "./cloud-pdf-texts.ts";

import { AccountApiFailed } from "#core/api.ts";

/** A Zotero key has neither 0 nor 1. */
const keyOf = (at: number) =>
  AttachmentKey.make(
    `PDF${(0o10000 + at).toString(8).replaceAll(/./g, (digit) => String(Number(digit) + 2))}`,
  );

const callsWith = (
  pdfText: Partial<AccountPdfTexts>,
  connection: Account["Service"]["api"]["zotero"]["connection"] = Effect.never,
) =>
  cloudPdfTextCalls(
    stubService<Account["Service"]>("Account", {
      api: stubService<Account["Service"]["api"]>("api", {
        me: Effect.never,
        zotero: { connection, checkKey: Effect.never },
        pdfText: stubService<AccountPdfTexts>("pdfText", {
          state: Effect.never,
          start: Effect.never,
          remove: Effect.never,
          ...pdfText,
        }),
        library: stubService<Account["Service"]["api"]["library"]>("library", {
          state: Effect.never,
          sync: Effect.never,
        }),
      }),
      state: Effect.never,
      changes: Stream.never,
    }),
  );

const pageHit = (at: number, pdf_page: number | null, unlisted = 0) => ({
  library: { type: "group" as const, id: 7 },
  key: keyOf(at),
  page_label: "iv",
  pdf_page,
  link: pdf_page === null ? null : `#page=${pdf_page}&exact=the+gate`,
  quality: "read" as const,
  snippet: "the gate",
  ranges: [[4, 8] as const],
  unlisted,
});

it.effect(
  "gives each page that ZotLit Cloud found with its place in the PDF, and says that there can be more only when ZotLit Cloud says so",
  () =>
    Effect.gen(function* () {
      const answer = (pages: number, { building = false, cut = false } = {}) =>
        callsWith({
          search: () =>
            Effect.succeed({
              object: "pdf_text_search" as const,
              status: building ? ("building" as const) : ("ready" as const),
              progress: building ? { done: 1, total: 9 } : null,
              hits: [
                pageHit(9, null),
                ...Array.from({ length: pages }, (_, at) =>
                  pageHit(0, at + 1, at),
                ),
              ],
              cut,
            }),
        }).searchPages("gate");
      const two = yield* answer(2, { building: true });
      assert.deepStrictEqual(two.state, {
        _tag: "Building",
        done: 1,
        total: 9,
      });
      assert.deepStrictEqual(two.pages[1], {
        library: { type: "group", id: 7 },
        key: keyOf(0),
        pageIndex: 1,
        pageLabel: "iv",
        snippet: "the gate",
        ranges: [[4, 8]],
        unlisted: 1,
        anchor: {
          exact: "the gate",
          prefix: "",
          suffix: "",
          hint: { kind: "pdf", pageIndex: 1 },
        },
      });
      assert.strictEqual(two.pages.length, 2);
      const all = yield* answer(CLOUD_PAGES_OF_PDF);
      assert.isFalse(all.cut);
      const some = yield* answer(CLOUD_PAGES_OF_PDF, { cut: true });
      assert.isTrue(some.cut);
    }),
);

it.effect("marks only the page whose text is garbled in the PDF", () =>
  Effect.gen(function* () {
    const { pages } = yield* callsWith({
      search: () =>
        Effect.succeed({
          object: "pdf_text_search" as const,
          status: "ready" as const,
          progress: null,
          hits: [
            pageHit(0, 1),
            { ...pageHit(0, 2), quality: "broken-cmap" as const },
          ],
          cut: false,
        }),
    }).searchPages("gate");
    assert.deepStrictEqual(
      pages.map(({ quality }) => quality),
      [undefined, "broken-cmap"],
    );
  }),
);

it.effect(
  "asks about a large library in parts that ZotLit Cloud takes, and names each PDF of the answers",
  () =>
    Effect.gen(function* () {
      const sizes: number[] = [];
      const check: AccountPdfTexts["check"] = ({ holders }) =>
        Effect.sync(() => {
          sizes.push(holders.length);
          return {
            object: "pdf_text_check" as const,
            missing: holders.slice(0, 1),
            not_in_copy: holders.slice(1, 2),
          };
        });
      const cloud = callsWith({ check });
      const pdfs = Array.from(
        { length: MAX_PDF_TEXT_HOLDERS + 2 },
        (_, at) => ({
          library: { type: "user" as const, id: 42 },
          key: keyOf(at),
          md5: String(at),
        }),
      );

      const answer = yield* cloud.check(
        { syncId: "sync", recordVersion: 1 },
        pdfs,
      );

      assert.deepStrictEqual(sizes, [MAX_PDF_TEXT_HOLDERS, 2]);
      assert.deepStrictEqual(
        answer.missing.map(({ md5 }) => md5),
        ["0", "1000"],
      );
      assert.deepStrictEqual(
        answer.notInCopy.map(({ md5 }) => md5),
        ["1", "1001"],
      );
    }),
);

it.effect(
  "says that Zotero is connected only while ZotLit Cloud has a key that Zotero accepts, and a failed read says nothing",
  () =>
    Effect.gen(function* () {
      const failing = (code?: ErrorCode) =>
        callsWith(
          {},
          Effect.fail(
            AccountApiFailed.make({
              category: "status",
              status: 409,
              ...(code !== undefined && { code }),
            }),
          ),
        ).zoteroConnected;
      const connected = yield* callsWith(
        {},
        Effect.succeed({
          object: "zotero_connection" as const,
          user_id: 7,
          user_name: "ada",
          key: Redacted.make("key"),
          access: {},
          status: "active" as const,
        }),
      ).zoteroConnected;
      assert.isTrue(connected);
      const missing = yield* failing("zotero_not_connected");
      assert.isFalse(missing);
      const refused = yield* failing("zotero_key_refused");
      assert.isFalse(refused);
      const { problem } = yield* Effect.flip(failing());
      assert.strictEqual(problem, "failed");
    }),
);
