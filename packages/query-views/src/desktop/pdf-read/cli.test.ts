import type { PdfScenario } from "#__fixtures__/pdf-read.ts";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { pathToFileURL } from "node:url";
import { describe, expect } from "vitest";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { PdfTextFacts } from "@zotlit/zotero-reads/contract/rpc.ts";

import { PDF_PATH, pdfReadOf } from "#__fixtures__/pdf-read.ts";

const SCAN: PdfTextFacts = {
  _tag: "Read",
  pageCount: 2,
  textPages: 0,
  pageLabels: [null, null],
};

const UNREAD: PdfTextFacts = { _tag: "Unread", file: "unread" };

const COUNTS = { searchable: 1, unindexed: 0, noText: 0, fileMissing: 0 };

const read = (params: Record<string, string>, scenario?: PdfScenario) =>
  Effect.flatMap(pdfReadOf(scenario), (handler) => handler(cliInput(params)));

const withStableUrl = (text: string) =>
  text.replaceAll(pathToFileURL(PDF_PATH).href, "<attachment url>");

const codeOf = (text: string): unknown => {
  const { ok, diagnostic } = JSON.parse(text) as {
    ok: boolean;
    diagnostic?: { code: string };
  };
  return ok ? "ok" : diagnostic?.code;
};

describe("zotlit:read", () => {
  it.effect("answers the key of an annotation with its page", () =>
    Effect.gen(function* () {
      const answer = yield* read({ key: "ANN2INK2" });
      expect(withStableUrl(answer)).toMatchSnapshot("annotation");
    }),
  );

  it.effect("answers a range of page labels, and names the next call", () =>
    Effect.gen(function* () {
      const answer = yield* read({ key: "PDF2LIVE", pages: "705-706" });
      expect(JSON.parse(answer)).toMatchObject({
        truncated: false,
        continue: "key=PDF2LIVE pdf-pages=6-7,unread",
        pages: [
          { pdfPage: 4, pageLabel: "705" },
          { pdfPage: 5, pageLabel: "706" },
        ],
      });
    }),
  );

  it.effect("tells which pages an agent cannot trust", () =>
    Effect.gen(function* () {
      const answer = yield* read(
        { key: "PDF2LIVE", "pdf-pages": "1-2" },
        {
          pages: [
            { quality: "scanned-no-text", blocks: [] },
            { quality: "failed", blocks: [] },
          ],
        },
      );
      expect(JSON.parse(answer)).toMatchObject({
        pages: [
          { pdfPage: 1, quality: "scanned-no-text", blocks: [] },
          { pdfPage: 2, quality: "failed", blocks: [] },
        ],
      });
    }),
  );

  it.effect("makes an outline for a PDF with no bookmarks, and says so", () =>
    Effect.gen(function* () {
      const answer = yield* read(
        { key: "PDF2LIVE", outline: "all" },
        {
          outline: [],
          generated: [
            {
              title: "Methods",
              level: 1,
              target: { kind: "pdf", pageIndex: 3, top: 640 },
            },
          ],
        },
      );
      expect(JSON.parse(answer)).toMatchObject({
        outlineSource: "generated",
        outlineCount: 1,
        outline: [{ level: 1, title: "Methods", pdfPage: 4, pageLabel: "705" }],
      });
    }),
  );

  it.effect("answers a part of the outline with the page of each entry", () =>
    Effect.gen(function* () {
      const answer = yield* read({ key: "PDF2LIVE", outline: "2-" });
      expect(withStableUrl(answer)).toMatchSnapshot("outline");
    }),
  );

  it.effect("answers the outline of a scan", () =>
    Effect.gen(function* () {
      const answer = yield* read(
        { key: "PDF2LIVE", outline: "all" },
        { facts: SCAN },
      );
      expect(codeOf(answer)).toBe("ok");
    }),
  );

  it.effect("lists the PDFs of a paper that has more than one", () =>
    Effect.gen(function* () {
      const answer = yield* read({ key: "ART2FULL" });
      expect(withStableUrl(answer)).toMatchSnapshot("several PDFs");
    }),
  );

  it.effect.each<
    [code: string, params: Record<string, string>, given?: PdfScenario]
  >([
    ["key-not-found", { key: "ZZZZ9999" }],
    ["key-not-found", { key: "PDF2TRSH" }],
    ["no-pdf", { key: "BK2MNTH2" }],
    ["not-a-pdf", { key: "URL2LIVE" }],
    ["invalid-argument", { key: "PDF2LIVE", pages: "1", "pdf-pages": "1" }],
    ["invalid-argument", { key: "PDF2LIVE", "pdf-pages": "0" }],
    ["page-not-found", { key: "PDF2LIVE", "pdf-pages": "13" }],
    ["invalid-argument", { key: "PDF2LIVE", outline: "4" }],
    ["no-outline", { key: "PDF2LIVE", outline: "all" }, { outline: [] }],
    [
      "no-text",
      { key: "PDF2LIVE", outline: "all" },
      { facts: SCAN, outline: [] },
    ],
    ["no-pdf-text", { key: "PDF2LIVE" }, { facts: null }],
    [
      "unreadable-pdf",
      { key: "PDF2LIVE" },
      { facts: { _tag: "Read", pageCount: 0, textPages: 0, pageLabels: [] } },
    ],
    ["no-text", { key: "PDF2LIVE" }, { facts: SCAN }],
    ["still-reading", { key: "PDF2LIVE" }, { facts: UNREAD }],
    [
      "still-reading",
      { key: "PDF2LIVE" },
      {
        facts: { _tag: "Unindexed" },
        state: { _tag: "Off", searchable: 0, unindexed: 1 },
      },
    ],
    [
      "still-reading",
      { key: "PDF2LIVE" },
      {
        facts: { _tag: "Unread", file: "changed" },
        state: { _tag: "On", ...COUNTS, unread: 0 },
      },
    ],
    [
      "not-read",
      { key: "PDF2LIVE" },
      {
        facts: { _tag: "Unread", file: "missing" },
        state: { _tag: "On", ...COUNTS, unread: 3 },
      },
    ],
    ...(
      [
        ["reading-off", { _tag: "Off", searchable: 1, unindexed: 3 }],
        ["reader-missing", { _tag: "NoReader", searchable: 0, unindexed: 3 }],
        ["still-reading", { _tag: "On", ...COUNTS, unread: 3 }],
        ["not-read", { _tag: "On", ...COUNTS, unread: 0, unindexed: 3 }],
        ["not-read", { _tag: "On", ...COUNTS, unread: 0 }],
      ] satisfies [string, PdfTextState][]
    ).map(
      ([code, state]) =>
        [code, { key: "PDF2LIVE" }, { facts: UNREAD, state }] satisfies [
          string,
          object,
          object,
        ],
    ),
  ])("refuses with %s", ([code, params, given]) =>
    Effect.gen(function* () {
      const answer = yield* read(params, given);
      expect(codeOf(answer)).toBe(code);
    }),
  );
});
