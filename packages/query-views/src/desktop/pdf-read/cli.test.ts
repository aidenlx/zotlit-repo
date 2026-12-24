import { it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import { describe, expect } from "vitest";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  inProcessClient,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  PdfOutlineEntry,
  PdfTextFacts,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";
import { PdfTexts } from "@zotlit/zotero-reads/worker/pdf-texts.ts";

import { pdfReadHandler } from "./cli.ts";

const PAPER: PdfTextFacts = {
  _tag: "Read",
  pageCount: 12,
  textPages: 12,
  pageLabels: Array.from({ length: 12 }, (_, at) => `${at + 702}`),
};

const SCAN: PdfTextFacts = {
  _tag: "Read",
  pageCount: 2,
  textPages: 0,
  pageLabels: [null, null],
};

const UNREAD: PdfTextFacts = { _tag: "Unread", fileMissing: false };

const OUTLINE: PdfOutlineEntry[] = [
  { title: "Methods", level: 1, pageIndex: 1 },
  { title: "Sample", level: 2, pageIndex: 2 },
  { title: "Supplement", level: 1, pageIndex: null },
];

const COUNTS = { searchable: 1, unindexed: 0, noText: 0, fileMissing: 0 };

function read(
  params: Record<string, string>,
  {
    facts = PAPER,
    state = null,
    outline = OUTLINE,
  }: {
    facts?: PdfTextFacts;
    state?: PdfTextState | null;
    outline?: PdfOutlineEntry[];
  } = {},
) {
  return Effect.gen(function* () {
    const { db } = yield* Effect.acquireDisposable(
      Effect.sync(() =>
        openScenarioDatabase(connectClient, { annotations: true }),
      ),
    );
    const client = inProcessClient(layerRcRef(sharedClientOpener(db)), {
      pdfTexts: Layer.mock(PdfTexts, {
        changes: Stream.empty,
        facts: () => Effect.succeed(facts),
        outline: () => Effect.succeed(outline),
        pageTexts: ({ first, end }) =>
          Effect.succeed(
            Array.from(
              { length: end - first },
              (_, at) => `Text ${first + at + 1}.`,
            ),
          ),
      }),
    });
    const services = yield* Layer.build(
      Layer.mergeAll(
        layerZoteroReads(client),
        Layer.mock(PdfTextReading, { changes: Stream.make(state) }),
        Layer.succeed(
          ObsidianEnv,
          stubService<ObsidianEnv["Service"]>("ObsidianEnv", {
            vaultName: "Research",
          }),
        ),
        Layer.succeed(VaultDiskOption, Option.none()),
      ),
    );
    const handler = yield* Effect.provideContext(pdfReadHandler, services);
    return yield* handler(cliInput(params));
  });
}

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
      expect(answer).toMatchSnapshot("annotation");
    }),
  );

  it.effect("answers a range of page labels, and names the next call", () =>
    Effect.gen(function* () {
      const answer = yield* read({ key: "PDF2LIVE", pages: "705-706" });
      expect(JSON.parse(answer)).toMatchObject({
        truncated: false,
        continue: "key=PDF2LIVE pdf-pages=6-7",
        pages: [
          { pdfPage: 4, pageLabel: "705", text: "Text 4." },
          { pdfPage: 5, pageLabel: "706", text: "Text 5." },
        ],
      });
    }),
  );

  it.effect("answers a part of the outline with the page of each entry", () =>
    Effect.gen(function* () {
      const answer = yield* read({ key: "PDF2LIVE", outline: "2-" });
      expect(answer).toMatchSnapshot("outline");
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
      expect(answer).toMatchSnapshot("several PDFs");
    }),
  );

  it.effect.each<
    [
      code: string,
      params: Record<string, string>,
      given?: {
        facts?: PdfTextFacts;
        state?: PdfTextState | null;
        outline?: PdfOutlineEntry[];
      },
    ]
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
      "not-read",
      { key: "PDF2LIVE" },
      {
        facts: { _tag: "Unread", fileMissing: true },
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
