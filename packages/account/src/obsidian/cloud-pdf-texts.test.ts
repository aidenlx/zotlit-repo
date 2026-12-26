import type { Account } from "#core/account.ts";
import type { AccountPdfTexts } from "#core/pdf-text.ts";
import { assert, it } from "@effect/vitest";
import { Effect, Stream } from "effect";

import { AttachmentKey, MAX_PDF_TEXT_HOLDERS } from "@zotlit/cloud-contract";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { cloudPdfTextCalls } from "./cloud-pdf-texts.ts";

/** A Zotero key has neither 0 nor 1. */
const keyOf = (at: number) =>
  AttachmentKey.make(
    `PDF${(0o10000 + at).toString(8).replaceAll(/./g, (digit) => String(Number(digit) + 2))}`,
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
      const cloud = cloudPdfTextCalls(
        stubService<Account["Service"]>("Account", {
          api: stubService<Account["Service"]["api"]>("api", {
            pdfText: stubService<AccountPdfTexts>("pdfText", {
              check,
              state: Effect.never,
              start: Effect.never,
              remove: Effect.never,
            }),
            library: stubService<Account["Service"]["api"]["library"]>(
              "library",
              { sync: Effect.never },
            ),
          }),
          state: Effect.never,
          changes: Stream.never,
        }),
      );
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
