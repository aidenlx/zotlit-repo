import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { PdfHolder } from "#interface.ts";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { encodeRecord, RECORD_VERSION } from "@zotlit/db/pdf-record";
import type { ContractPdf } from "@zotlit/query-views/__fixtures__/pdf-read-contract.ts";
import {
  CONTRACT_PDFS,
  CONTRACT_READS,
  POSITION_PAST_END,
  textPagesOf,
} from "@zotlit/query-views/__fixtures__/pdf-read-contract.ts";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import {
  base64,
  changeMd5InZotero,
  md5Of,
  partsOf,
  pdfsInZotero,
  upload,
} from "#__fixtures__/pdf-texts.ts";

let server: WorkloadServer;
let served: ServedCase;
let worker: ReplicaWorker;

beforeAll(async () => {
  server = await startWorkloadServer();
  served = await serveCase(server, "small@0.1#1/scattered-edits");
  worker = await startReplicaWorker({ api: served.baseUrl });
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

/** On page 3 of the paper, over a line end. */
const PHRASE = "泥沙观测数据";

const keyOf = ({ library: { type, id }, key }: PdfHolder) =>
  type === "group" ? `${key}g${id}` : key;

interface Answer {
  readonly diagnostic?: { readonly code: string; readonly hint: string };
  readonly warnings?: readonly {
    readonly message: string;
    readonly hint: string;
  }[];
  readonly rows?: readonly {
    readonly values: {
      readonly matches: readonly {
        readonly key: string;
        readonly pdfPage: number;
      }[];
    };
  }[];
  readonly pages?: readonly {
    readonly blocks: readonly { readonly text: string }[];
  }[];
}

const answerOf = async (
  object: string,
  method: string,
  args: Readonly<Record<string, string>>,
) => JSON.parse(await worker.read(object, method, args)) as Answer;

const read = (object: string, args: Readonly<Record<string, string>>) =>
  answerOf(object, "read", args);

const searchPages = (
  object: string,
  { search = `"${PHRASE}"`, method = "query" } = {},
) =>
  answerOf(object, method, {
    search,
    "search-in": "page",
    library: "all",
    fields: "title,matches",
  });

function annotationOfThePaper(annotationPosition: string): string {
  const { user } = server.api;
  const [paper] = pdfsInZotero(server, 2);
  const [key] = [...user.items].find(
    ([, { data }]) => data.itemType === "annotation" && data.deleted !== 1,
  )!;
  user.updateItem(key, { parentItem: paper!.key, annotationPosition });
  return key;
}

/** Two PDFs of the library: the paper in My Library, and the scan in a group. */
async function withContractPdfs(object: string, { on = true } = {}) {
  const [paper, scan] = pdfsInZotero(server, 2) as [PdfHolder, PdfHolder];
  const holders = { paper, scan };
  for (const pdf of ["paper", "scan"] as const)
    changeMd5InZotero(server, holders[pdf], CONTRACT_PDFS[pdf].md5);
  await syncToEnd(worker, object, served);
  if (on) await worker.call(object, "startPdfTexts");
  const keep = async (
    pdf: ContractPdf,
    outline = CONTRACT_PDFS[pdf].record.outline,
  ) => {
    const { md5, record } = CONTRACT_PDFS[pdf];
    const { syncId } = await worker.call<{ syncId: string }>(
      object,
      "pdfTexts",
    );
    const { pages } = record;
    const change = {
      pageCount: pages.length,
      textPages: textPagesOf(record),
      parts: encodeRecord({ ...record, outline }).map((part) =>
        base64(deflateRawSync(part)),
      ),
    };
    expect(
      await worker.call(
        object,
        "keepPdfText",
        upload(syncId, { ...holders[pdf], md5 }, change),
      ),
    ).toEqual({ state: "kept" });
  };
  return { holders, keys: { paper: keyOf(paper), scan: keyOf(scan) }, keep };
}

const indexed = (object: string) =>
  vi.waitFor(
    async () => {
      expect(await worker.call(object, "pdfTexts")).toMatchObject({
        unindexed: 0,
      });
    },
    { timeout: 60_000, interval: 50 },
  );

test("zotlit:read gives the pages and the bookmarks of the contract from the texts of the cloud copy, and a page search leads to its page", async () => {
  const object = "contract";
  const annotationPastEnd = annotationOfThePaper(POSITION_PAST_END);
  const { keys, keep } = await withContractPdfs(object);
  await keep("paper");
  await keep("scan");
  await indexed(object);
  for (const { of, args, answer } of CONTRACT_READS)
    expect(
      await read(object, { key: { ...keys, annotationPastEnd }[of], ...args }),
    ).toMatchObject(answer);

  const { warnings, rows } = await searchPages(object);
  expect(warnings).toEqual([]);
  const [match] = rows![0]!.values.matches;
  expect(match).toMatchObject({ key: keys.paper, pdfPage: 3 });
  const { pages } = await read(object, {
    key: match!.key,
    "pdf-pages": `${match!.pdfPage}`,
  });
  expect(pages![0]!.blocks[0]!.text.replaceAll("\n", "")).toContain(PHRASE);
});

test("zotlit:read tells why it has no text or no outline of a PDF, and a page search warns only when the sync of the texts is off", async () => {
  const object = "refusals";
  const { keys, keep } = await withContractPdfs(object, { on: false });
  const { paper: key } = keys;
  const refusal = async (args = {}) =>
    (await read(object, { key, ...args })).diagnostic;
  const warnings = async () => (await searchPages(object)).warnings;
  const turnOn = expect.stringContaining(
    "in the ZotLit settings of Obsidian on the computer that has Zotero",
  ) as string;

  expect(await refusal()).toMatchObject({ code: "reading-off", hint: turnOn });
  expect(await warnings()).toMatchObject([{ hint: turnOn }]);

  await worker.call(object, "startPdfTexts");
  expect(await refusal()).toMatchObject({
    code: "not-read",
    hint: expect.stringContaining('"Read PDFs for search" is on') as string,
  });
  expect(await warnings()).toEqual([]);

  await worker.call(object, "holdAlarms");
  await keep("paper", []);
  expect(await refusal()).toMatchObject({ code: "still-reading" });
  await worker.call(object, "releaseAlarms");
  await indexed(object);
  expect(await refusal({ outline: "all" })).toMatchObject({
    code: "no-outline",
    message: "This PDF has no bookmarks.",
  });
});

test("after a sync that brings a replaced PDF, no answer has the text of the earlier file, and the text of the new file takes its place", async () => {
  const object = "replaced";
  const { holders, keys, keep } = await withContractPdfs(object);
  await keep("paper");
  await indexed(object);
  const { paper: key } = keys;
  expect((await searchPages(object)).rows).toHaveLength(1);

  const replaced = { ...holders.paper, md5: md5Of("the new version") };
  changeMd5InZotero(server, replaced, replaced.md5);
  await syncToEnd(worker, object, served);
  expect.soft(await read(object, { key })).toMatchObject({
    diagnostic: { code: "not-read" },
  });
  expect.soft((await searchPages(object)).rows).toEqual([]);
  const { syncId } = await worker.call<{ syncId: string }>(object, "pdfTexts");
  expect
    .soft(
      await worker.call(object, "missingPdfTexts", syncId, RECORD_VERSION, [
        replaced,
      ]),
    )
    .toMatchObject({ missing: [replaced] });

  await worker.call(
    object,
    "keepPdfText",
    upload(syncId, replaced, { parts: partsOf("clover").map(base64) }),
  );
  await indexed(object);
  expect(await read(object, { key, "pdf-pages": "1" })).toMatchObject({
    pages: [{ blocks: [{ text: "clover" }] }],
  });
  expect((await searchPages(object, { search: "clover" })).rows).toHaveLength(
    1,
  );
});

test("endPdfTexts() waits for a zotlit:query that searches the pages, which still gives each page", async () => {
  const object = "purge";
  await syncToEnd(worker, object, served);
  const syncId = await worker.call<string>(object, "startPdfTexts");
  const pdfs = pdfsInZotero(server, 20);
  for (const pdf of pdfs)
    await worker.call(
      object,
      "keepPdfText",
      upload(syncId, pdf, { parts: partsOf("clover").map(base64) }),
    );
  await indexed(object);
  await worker.call(object, "readInChunksOf", 1);
  const { rows } = await searchPages(object, {
    search: "clover",
    method: "queryAndEndPdfTextsInIt",
  });
  expect(
    rows!.flatMap(({ values }) => values.matches.map(({ pdfPage }) => pdfPage)),
  ).toEqual(pdfs.map(() => 1));
  expect(await worker.call(object, "pdfTexts")).toEqual({ state: "off" });
});
