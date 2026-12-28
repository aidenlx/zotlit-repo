import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { StoredPdfTexts } from "#__fixtures__/worker.ts";
import type {
  PdfHolder,
  PdfPageAnswer,
  PdfTextCheckAnswer,
  PdfTextKeepAnswer,
  PdfTextState,
} from "#interface.ts";
import { createHash, randomBytes } from "node:crypto";
import { globSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { RECORD_VERSION } from "@zotlit/db/pdf-record";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  answered,
  copyDigest,
  serveCase,
  syncToEnd,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";
import {
  base64,
  changeMd5InZotero,
  md5Of,
  partsOf,
  pdfsInZotero as pdfsOf,
  upload,
} from "#__fixtures__/pdf-texts.ts";
import { PDF_TEXT_RULES } from "#interface.ts";
import {
  HELD_LIMIT_BYTES,
  MAX_INDEXED_PAGES,
  PDF_PART_BYTES,
} from "#limits.ts";

const CASE = "small@0.1#1/scattered-edits";
const PDFS = 5;

let server: WorkloadServer;
let served: ServedCase;
let worker: ReplicaWorker;
const disk = mkdtempDisposableSync(join(tmpdir(), "pdf-texts-"));

beforeAll(async () => {
  server = await startWorkloadServer();
  served = await serveCase(server, CASE);
  worker = await startReplicaWorker({
    api: served.baseUrl,
    persist: disk.path,
  });
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
  disk.remove();
});

const pdfsInZotero = () => pdfsOf(server, PDFS);

const allowUploadsOfOtherBytes = (pdfs: readonly PdfHolder[]) => {
  for (const pdf of pdfs) changeMd5InZotero(server, pdf, null);
};

const keep = (object: string, ...of: Parameters<typeof upload>) =>
  worker.call<PdfTextKeepAnswer>(object, "keepPdfText", upload(...of));

const check = (object: string, syncId: string, holders: readonly PdfHolder[]) =>
  worker.call<PdfTextCheckAnswer>(
    object,
    "missingPdfTexts",
    syncId,
    RECORD_VERSION,
    holders,
  );

const recordOfRandomBytes = (sizes: readonly number[]) =>
  sizes.map((size, at) => {
    const facts =
      at === 0
        ? { version: 1, pageLabels: null, detectedLabels: null, outline: [] }
        : { status: [], facts: {}, lines: {} };
    const random = randomBytes(size).toString("base64");
    return deflateRawSync(JSON.stringify({ ...facts, random }));
  });

const stored = (object: string) =>
  worker.call<StoredPdfTexts | null>(object, "storedPdfTexts");
const storage = (object: string) =>
  worker.call<{ rows: number; choice: number }>(object, "pdfTextStorage");
const restart = (object: string) =>
  worker.call(object, "restart").catch(() => undefined);

async function synced(object: string, request: ServedCase = served) {
  expect((await syncToEnd(worker, object, request)).state).toBe("ready");
}

async function withTexts(object: string) {
  await synced(object);
  const syncId = await worker.call<string>(object, "startPdfTexts");
  const pdfs = pdfsInZotero();
  expect(pdfs).toHaveLength(PDFS);
  for (const pdf of pdfs)
    expect(await keep(object, syncId, pdf)).toEqual({ state: "kept" });
  return { syncId, pdfs };
}

const byKey = <A extends { readonly key: string }>(rows: readonly A[]) =>
  rows.toSorted((a, b) => (a.key < b.key ? -1 : 1));

const expectTextsOf = async (object: string, pdfs: readonly PdfHolder[]) => {
  const holders = byKey(pdfs.map(({ key, md5 }) => ({ key, md5 })));
  const now = (await stored(object))!;
  expect(now.holders).toEqual(holders);
  expect(now.texts.map(({ md5 }) => md5)).toEqual(
    pdfs.map(({ md5 }) => md5).toSorted(),
  );
  expect(
    now.files.map(({ key, md5, keyInLibrary }) => ({ key, md5, keyInLibrary })),
  ).toEqual(holders.map((holder) => ({ ...holder, keyInLibrary: holder.key })));
  return now;
};

const itemIDs = ({ files }: StoredPdfTexts) =>
  files.map(({ itemID }) => itemID);

async function rebuildAtNextSync(object: string) {
  const { user } = server.api;
  user.deleteItem(
    [...user.items.values()].find(({ data }) => data.itemType === "note")!.data
      .key,
  );
  await worker.call(
    object,
    "changeStoredCopy",
    "update replicaSyncMeta set value = 'de-DE' where key = 'zoteroLocale'",
  );
  await restart(object);
}

describe("the PDF texts of a copy", () => {
  test("are off until startPdfTexts(), which answers one syncId, and count the texts", async () => {
    const object = "counts";
    await synced(object);
    expect(await worker.call(object, "pdfTexts")).toEqual({ state: "off" });
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const on = { state: "on", syncId, recordVersion: RECORD_VERSION } as const;
    expect(await worker.call(object, "pdfTexts")).toEqual({
      ...on,
      texts: 0,
      unindexed: 0,
      bytes: 0,
    });
    const [first, second] = pdfsInZotero();
    await worker.call(object, "holdAlarms");
    await keep(object, syncId, first!);
    await keep(object, syncId, second!, { textPages: 0, parts: [] });
    const { bytes, ...state } = await worker.call<
      Extract<PdfTextState, { state: "on" }>
    >(object, "pdfTexts");
    expect(state).toEqual({ ...on, texts: 2, unindexed: 1 });
    expect(bytes).toBeGreaterThan(0);
    await restart(object);
    expect(await worker.call(object, "startPdfTexts")).toBe(syncId);
    expect(await worker.call(object, "pdfTexts")).toMatchObject({
      ...on,
      texts: 2,
    });
  });

  test("missingPdfTexts() names the PDFs with no text, those that Zotero replaced, and those that the copy does not have", async () => {
    const object = "missing";
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [held, earlier, unread] = pdfsInZotero() as [
      PdfHolder,
      PdfHolder,
      PdfHolder,
    ];
    await keep(object, syncId, held);
    await keep(object, syncId, earlier);
    const replaced = { ...earlier, md5: md5Of("the new version") };
    changeMd5InZotero(server, replaced, replaced.md5);
    await synced(object);
    const otherFile = { ...unread, md5: md5Of("other bytes") };
    const noSuchKey = { ...held, key: "ZZZZZZZZ" };
    const otherUser = { ...unread, library: { type: "user", id: 43 } } as const;
    expect(
      await check(object, syncId, [
        held,
        replaced,
        unread,
        otherFile,
        noSuchKey,
        otherUser,
      ]),
    ).toEqual({
      state: "checked",
      missing: [replaced, unread],
      notInCopy: [otherFile, noSuchKey, otherUser],
    });
  });

  test("stay when the library downloads again and its items get new item IDs", async () => {
    const object = "rebuild";
    const { syncId, pdfs } = await withTexts(object);
    const before = await expectTextsOf(object, pdfs);
    await rebuildAtNextSync(object);
    await synced(object);
    const after = await expectTextsOf(object, pdfs);
    expect(after.texts).toEqual(before.texts);
    expect(itemIDs(after)).not.toEqual(itemIDs(before));
    expect(await check(object, syncId, pdfs)).toEqual({
      state: "checked",
      missing: [],
      notInCopy: [],
    });
  });

  test("get their new item IDs at the next call when the object stops before it matches them", async () => {
    const object = "stop after a rebuild";
    const { syncId, pdfs } = await withTexts(object);
    const before = await expectTextsOf(object, pdfs);
    await rebuildAtNextSync(object);
    await worker.call(object, "stopAt", {
      effect: "match-pdf-texts",
      when: "before",
    });
    await syncToEnd(worker, object, served).catch(() => undefined);
    await waitForEnd(worker, object);
    expect(itemIDs((await stored(object))!)).toEqual(itemIDs(before));
    expect(await check(object, syncId, pdfs)).toMatchObject({ missing: [] });
    expect(itemIDs(await expectTextsOf(object, pdfs))).not.toEqual(
      itemIDs(before),
    );
  });

  test("go after a sync when Zotero deletes the attachment, and at an upload of other bytes for an attachment with no md5 in Zotero", async () => {
    const object = "forget";
    allowUploadsOfOtherBytes(pdfsInZotero());
    const { syncId, pdfs } = await withTexts(object);
    const [deleted, trashed, changed, ...others] = pdfs as [
      PdfHolder,
      PdfHolder,
      PdfHolder,
      ...PdfHolder[],
    ];
    const longText = { ...trashed, md5: md5Of("long text") };
    await keep(object, syncId, longText, {
      parts: recordOfRandomBytes([200_000]).map(base64),
    });
    await expectTextsOf(object, [deleted, longText, changed, ...others]);
    server.api.user.deleteItem(deleted.key);
    server.api.user.trashItem(trashed.key);
    await synced(object);
    const { freePages } = await expectTextsOf(object, [changed, ...others]);
    expect(freePages).toBe(0);
    const otherBytes = { ...changed, md5: md5Of("other bytes") };
    await keep(object, syncId, otherBytes);
    await expectTextsOf(object, [otherBytes, ...others]);
  });

  test("stay while one of two attachments with the same bytes stays", async () => {
    const object = "two attachments";
    const [first, copy] = pdfsInZotero() as [PdfHolder, PdfHolder];
    changeMd5InZotero(server, copy, first.md5);
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const attachments = [first, copy].map(({ library, key }) => ({
      library,
      key,
    }));
    await keep(object, syncId, first, { attachments });
    server.api.user.trashItem(first.key);
    await synced(object);
    await expectTextsOf(object, [{ ...copy, md5: first.md5 }]);
  });

  test("go when they have another record version, and the object asks for them again", async () => {
    const object = "other version";
    const { syncId, pdfs } = await withTexts(object);
    await worker.call(
      object,
      "changePdfTexts",
      "update pdfText set version = version - 1",
    );
    await restart(object);
    expect(await worker.call(object, "pdfTexts")).toMatchObject({
      syncId,
      texts: 0,
    });
    expect(await check(object, syncId, pdfs)).toMatchObject({ missing: pdfs });
  });
});

describe("an upload that the object refuses", () => {
  test("changes nothing", async () => {
    const object = "refused";
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [pdf] = pdfsInZotero() as [PdfHolder];
    expect({
      off: await keep(object, "another sync", pdf),
      version: await keep(object, syncId, pdf, {
        recordVersion: RECORD_VERSION + 1,
      }),
      notInCopy: await keep(object, syncId, { ...pdf, key: "ZZZZZZZZ" }),
      otherFile: await keep(object, syncId, { ...pdf, md5: md5Of("earlier") }),
      bomb: await keep(object, syncId, pdf, {
        parts: [base64(deflateRawSync(Buffer.alloc(PDF_PART_BYTES + 1)))],
      }),
      notDeflate: await keep(object, syncId, pdf, {
        parts: [base64(new TextEncoder().encode("no deflate"))],
      }),
      noJson: await keep(object, syncId, pdf, {
        parts: [partsOf("a page")[0]!, deflateRawSync("no JSON")].map(base64),
      }),
      badKey: await keep(object, syncId, { ...pdf, key: "secret words" }),
    }).toEqual({
      off: { state: "off" },
      version: { state: "version" },
      notInCopy: { state: "not-in-copy" },
      otherFile: { state: "not-in-copy" },
      bomb: { state: "too-large" },
      notDeflate: { state: "invalid-request", reason: PDF_TEXT_RULES.parts },
      noJson: { state: "invalid-request", reason: PDF_TEXT_RULES.parts },
      badKey: { state: "invalid-request", reason: PDF_TEXT_RULES.key },
    });
    expect(await worker.call(object, "pdfTexts")).toMatchObject({ texts: 0 });
  });

  test("comes to an object with no copy, or during a sync", async () => {
    const object = "busy";
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [pdf] = pdfsInZotero() as [PdfHolder];
    expect(await keep(object, syncId, pdf)).toEqual({ state: "not-in-copy" });
    const apiKey = newApiKey();
    server.api.addKey(apiKey, READ_ALL_ACCESS);
    const request = { ...served, apiKey };
    await synced(object, request);
    const hold = worker.holdKey(apiKey);
    try {
      await worker.call(object, "sync", request);
      await answered("the first request", hold.held);
      expect(await keep(object, syncId, pdf)).toEqual({ state: "busy" });
      expect(await check(object, syncId, [pdf])).toEqual({ state: "busy" });
      expect(await worker.call(object, "pdfTexts")).toMatchObject({ syncId });
    } finally {
      hold.release();
    }
    expect((await waitForEnd(worker, object)).state).toBe("ready");
    expect(await keep(object, syncId, pdf)).toEqual({ state: "kept" });
  });
});

const search = (object: string, words: string, limit?: number) =>
  worker.call<PdfPageAnswer>(object, "searchPdfPages", {
    search: words,
    ...(limit !== undefined && { limit }),
  });

const indexed = (object: string, timeout = 60_000) =>
  vi.waitFor(
    async () => {
      expect(await worker.call(object, "pdfTexts")).toMatchObject({
        unindexed: 0,
      });
    },
    { timeout, interval: 50 },
  );

const READY = { _tag: "Ready", updating: false };

const pagesOf = ({ library, key }: PdfHolder) => ({
  state: "searched",
  hits: [
    { library, key },
    { library, key },
  ],
  index: { state: READY, cut: false },
});

function requestWithNewKey(): ServedCase {
  const apiKey = newApiKey();
  server.api.addKey(apiKey, READ_ALL_ACCESS);
  return { ...served, apiKey };
}

async function duringASync(object: string, run: () => Promise<void>) {
  const request = requestWithNewKey();
  const hold = worker.holdKey(request.apiKey);
  try {
    await worker.call(object, "sync", request);
    await answered("the first request", hold.held);
    await run();
  } finally {
    hold.release();
  }
  expect((await waitForEnd(worker, object)).state).toBe("ready");
}

describe("the search of the PDF pages", () => {
  test("answers the page with the words first, with its place and its marks", async () => {
    const object = "search";
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [wanted, other] = pdfsInZotero() as [PdfHolder, PdfHolder];
    const pages = ["Contents", "The hummingbird hovers over the red clover."];
    await keep(object, syncId, other, {
      parts: partsOf("A red bird.", "The clover is green.").map(base64),
    });
    await keep(object, syncId, wanted, {
      parts: partsOf(...pages).map(base64),
    });
    await indexed(object);
    const found = await search(object, "hummingbird clover");
    expect(found).toEqual({
      state: "searched",
      hits: [
        {
          library: wanted.library,
          key: wanted.key,
          pdfPage: 2,
          link: expect.stringContaining(
            `&md5=${wanted.md5.slice(0, 8)}`,
          ) as string,
          snippet: pages[1],
          ranges: [
            [4, 15],
            [36, 42],
          ],
        },
      ],
      index: { state: READY, cut: false },
    });
    expect(await search(object, "clover", 1)).toMatchObject({
      hits: [{}],
      index: { cut: true },
    });
  });

  test("counts the fourth page that matches in a PDF on its best hit, and answers no cut for it", async () => {
    const object = "pages of a PDF";
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [three, four] = pdfsInZotero() as [PdfHolder, PdfHolder];
    const habits = ["nests by a river", "hunts at dawn", "dives", "calls"];
    for (const [pdf, bird, pageCount] of [
      [three, "heron", 3],
      [four, "osprey", 4],
    ] as const)
      await keep(object, syncId, pdf, {
        pageCount,
        textPages: pageCount,
        parts: partsOf(
          ...habits.slice(0, pageCount).map((habit) => `The ${bird} ${habit}.`),
        ).map(base64),
      });
    await indexed(object);
    const pagesFor = async (words: string) => {
      const found = await search(object, words);
      return found.state === "searched"
        ? {
            unlisted: found.hits.map(({ unlisted }) => unlisted),
            cut: found.index.cut,
          }
        : found;
    };
    expect({
      three: await pagesFor("heron"),
      four: await pagesFor("osprey"),
    }).toEqual({
      three: { unlisted: [undefined, undefined, undefined], cut: false },
      four: { unlisted: [1, undefined, undefined], cut: false },
    });
  });

  test("shows the words of the search together, not one of them many times", async () => {
    const object = "words together";
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [pdf] = pdfsInZotero() as [PdfHolder];
    await keep(object, syncId, pdf, {
      parts: partsOf(
        `Clover, clover and clover. ${"The meadow is quiet. ".repeat(20)}A hummingbird finds clover.`,
        "Contents",
      ).map(base64),
    });
    await indexed(object);
    expect(await search(object, "hummingbird clover")).toMatchObject({
      hits: [{ snippet: expect.stringContaining("hummingbird") as string }],
    });
  });

  test("answers how many texts it can search while the index is not complete", async () => {
    const object = "building";
    await synced(object);
    await worker.call(object, "holdAlarms");
    const syncId = await worker.call<string>(object, "startPdfTexts");
    expect(await search(object, "words")).toMatchObject({
      hits: [],
      index: { state: READY },
    });
    const [pdf, later] = pdfsInZotero() as [PdfHolder, PdfHolder];
    await keep(object, syncId, pdf);
    await keep(object, syncId, later);
    expect(await search(object, pdf.md5)).toMatchObject({
      hits: [],
      index: { state: { _tag: "Building", done: 0, total: 2 } },
    });
    await worker.call(object, "releaseAlarms");
    await indexed(object);
    expect(await search(object, pdf.md5)).toMatchObject(pagesOf(pdf));
  });

  test("goes on during a sync of the library, also in an object that started for that sync", async () => {
    const object = "search during a sync";
    const { pdfs } = await withTexts(object);
    await indexed(object);
    await restart(object);
    const [pdf] = pdfs as [PdfHolder];
    await duringASync(object, async () => {
      expect(await search(object, pdf.md5)).toMatchObject(pagesOf(pdf));
    });
  });

  test("answers busy during a sync while the texts have the item IDs of an earlier download", async () => {
    const object = "earlier item IDs";
    const { pdfs } = await withTexts(object);
    await indexed(object);
    await worker.call(
      object,
      "changePdfTexts",
      "update pdfTextMeta set value = value - 1 where key = 'matchedGeneration'",
    );
    await restart(object);
    const [pdf] = pdfs as [PdfHolder];
    await duringASync(object, async () => {
      expect(await search(object, pdf.md5)).toEqual({ state: "busy" });
    });
    expect(await search(object, pdf.md5)).toMatchObject(pagesOf(pdf));
  });

  test("finds the texts after the library downloads again", async () => {
    const object = "search after a rebuild";
    const { pdfs } = await withTexts(object);
    await rebuildAtNextSync(object);
    await synced(object);
    await indexed(object);
    for (const pdf of pdfs)
      expect(await search(object, pdf.md5)).toMatchObject(pagesOf(pdf));
  });

  test("refuses with no texts, no copy, no word, or a condition", async () => {
    const object = "refused search";
    expect(await search(object, "words")).toEqual({ state: "off" });
    await worker.call(object, "startPdfTexts");
    expect(await search(object, "words")).toEqual({ state: "not-in-copy" });
    await synced(object);
    const refused = { state: "invalid-request", reason: PDF_TEXT_RULES.search };
    const [pdf] = pdfsInZotero() as [PdfHolder];
    const { syncId } = await worker.call<{ syncId: string }>(
      object,
      "pdfTexts",
    );
    await keep(object, syncId, pdf);
    expect({
      noWord: await search(object, " - "),
      condition: await search(object, "clover year:2020"),
      limit: await search(object, "clover", 0),
    }).toEqual({
      noWord: refused,
      condition: refused,
      limit: { state: "invalid-request", reason: PDF_TEXT_RULES.limit },
    });
  });
});

describe("the index of the PDF pages", () => {
  test("has the PDF of the most pages, and the object refuses one with a page more", async () => {
    const object = "most pages";
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [longest, tooLong] = pdfsInZotero() as [PdfHolder, PdfHolder];
    const pages = (count: number) => ({
      parts: partsOf(
        ...Array.from({ length: count }, (_, at) => md5Of(`${at}`)),
      ).map(base64),
    });
    expect(
      await keep(object, syncId, tooLong, pages(MAX_INDEXED_PAGES + 1)),
    ).toEqual({ state: "too-large" });
    expect(await check(object, syncId, [tooLong])).toMatchObject({
      missing: [tooLong],
    });
    expect(
      await keep(object, syncId, longest, pages(MAX_INDEXED_PAGES)),
    ).toEqual({ state: "kept" });
    await indexed(object);
    expect(
      await search(object, md5Of(`${MAX_INDEXED_PAGES - 1}`)),
    ).toMatchObject({
      hits: [{ key: longest.key, pdfPage: MAX_INDEXED_PAGES }],
      index: { state: READY },
    });
    expect(await worker.call(object, "pdfTexts")).toMatchObject({ texts: 1 });
  });

  test.each([
    [
      "page rules",
      [
        "update pdfText set rules = rules - 1",
        "update pageUnit set rules = rules - 1",
      ],
    ],
    [
      "tokenizer",
      ["update pdfTextMeta set value = value - 1 where key = 'tokenizer'"],
    ],
  ])(
    "starts again when the object starts with other %s",
    async (what, changes) => {
      const object = `other ${what}`;
      const { pdfs } = await withTexts(object);
      await indexed(object);
      for (const change of changes)
        await worker.call(object, "changePdfTexts", change);
      await restart(object);
      await indexed(object);
      for (const pdf of pdfs)
        expect(await search(object, pdf.md5)).toMatchObject(pagesOf(pdf));
    },
  );

  async function heldInAnIndexSlice(object: string) {
    await worker.call(object, "writeEachCommit");
    await synced(object);
    await worker.call(object, "holdAlarms");
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const pdfs = pdfsInZotero();
    for (const pdf of pdfs) await keep(object, syncId, pdf);
    await worker.call(object, "holdConfirms");
    await worker.call(object, "releaseAlarms");
    await answered("an index step", worker.call(object, "confirmHeld"));
    return { syncId, pdfs };
  }

  const dropAlarmSetDuringTheHold = (object: string) =>
    worker.call(object, "loseAlarm");

  test("goes on in the alarms after it when a slice ends at its bound", async () => {
    const object = "slices";
    await worker.call(object, "writeEachCommit");
    await synced(object);
    await worker.call(object, "indexSlicesOf", 100);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [pdf] = pdfsInZotero() as [PdfHolder];
    const { length: syncAlarms } = await worker.call<number[]>(
      object,
      "alarmRows",
    );
    const pages = Array.from({ length: 400 }, (_, at) => md5Of(`${at}`));
    await keep(object, syncId, pdf, { parts: partsOf(...pages).map(base64) });
    await indexed(object);
    expect(await search(object, md5Of("399"))).toMatchObject({
      hits: [{ key: pdf.key, pdfPage: 400 }],
      index: { state: READY },
    });
    expect(
      (await worker.call<number[]>(object, "alarmRows")).length,
    ).toBeGreaterThan(syncAlarms + 2);
  });

  test("ends while searches run without a pause, each with more rows than a slice", async () => {
    const object = "nonstop searches";
    await worker.call(object, "writeEachCommit");
    await synced(object);
    const rowsOfSlice = 100;
    await worker.call(object, "indexSlicesOf", rowsOfSlice);
    await worker.call(object, "readRowsInEachSearch", rowsOfSlice);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [pdf] = pdfsInZotero() as [PdfHolder];
    const pages = Array.from({ length: 400 }, (_, at) => md5Of(`${at}`));
    await keep(object, syncId, pdf, { parts: partsOf(...pages).map(base64) });
    let isIndexed = false;
    const searches = Array.from({ length: 3 }, async () => {
      while (!isIndexed) await search(object, "words");
    });
    try {
      await indexed(object, 10_000);
    } finally {
      isIndexed = true;
      await Promise.all(searches);
    }
    expect(await search(object, md5Of("399"))).toMatchObject({
      hits: [{ key: pdf.key, pdfPage: 400 }],
      index: { state: READY },
    });
  });

  test("lets a search and an upload in during a slice, and indexes the text that came", async () => {
    const object = "calls in a slice";
    allowUploadsOfOtherBytes(pdfsInZotero());
    const { syncId, pdfs } = await heldInAnIndexSlice(object);
    await dropAlarmSetDuringTheHold(object);
    const [pdf] = pdfs as [PdfHolder];
    expect(await answered("the search", search(object, pdf.md5))).toMatchObject(
      { index: { state: { _tag: "Building", total: PDFS } } },
    );
    const changed = { ...pdf, md5: md5Of("other bytes") };
    let isKept = false;
    const kept = keep(object, syncId, changed).finally(() => {
      isKept = true;
    });
    while (!isKept) {
      await answered("an index step", worker.call(object, "confirmHeld"));
      await worker.call(object, "passConfirm");
    }
    expect(await kept).toEqual({ state: "kept" });
    expect(await search(object, changed.md5)).toMatchObject({
      hits: [],
      index: { state: { _tag: "Building" } },
    });
    await worker.call(object, "releaseConfirms");
    await indexed(object);
    expect(await search(object, changed.md5)).toMatchObject(pagesOf(changed));
    expect(await search(object, pdf.md5)).toMatchObject({ hits: [] });
  });

  test("ends its slice for a sync, and goes on after it", async () => {
    const object = "sync in a slice";
    const { pdfs } = await heldInAnIndexSlice(object);
    const request = requestWithNewKey();
    const hold = worker.holdKey(request.apiKey);
    try {
      await worker.call(object, "sync", request);
      expect(await worker.call(object, "status")).toMatchObject({
        state: "syncing",
      });
      await worker.call(object, "releaseConfirms");
      await answered("the first request", hold.held);
      await expect(indexed(object, 1000)).rejects.toThrow("unindexed");
    } finally {
      hold.release();
    }
    expect((await waitForEnd(worker, object)).state).toBe("ready");
    await indexed(object);
    for (const pdf of pdfs)
      expect(await search(object, pdf.md5)).toMatchObject(pagesOf(pdf));
  });

  test("ends its slice for a purge, and indexes the texts of the next choice", async () => {
    const object = "purge in a slice";
    const { pdfs } = await heldInAnIndexSlice(object);
    const incarnation = await worker.call(object, "incarnation");
    const purge = worker.call(object, "endPdfTexts");
    await worker.call(object, "releaseConfirms");
    await purge;
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [pdf] = pdfs as [PdfHolder];
    expect(await keep(object, syncId, pdf)).toEqual({ state: "kept" });
    await indexed(object);
    expect(await search(object, pdf.md5)).toMatchObject(pagesOf(pdf));
    expect(await worker.call(object, "incarnation")).toBe(incarnation);
  });

  test("goes on after a stop of the object in a slice, with no call", async () => {
    const object = "stop in a slice";
    const { pdfs } = await heldInAnIndexSlice(object);
    await restart(object);
    await worker.call(object, "alarmsEnded");
    for (const pdf of pdfs)
      expect(await search(object, pdf.md5)).toMatchObject(pagesOf(pdf));
  });
});

describe("the end of the PDF texts", () => {
  const GONE = { rows: 0, choice: 0 };

  test("endPdfTexts() removes each row of the text file and the choice, and keeps the library", async () => {
    const object = "purge";
    const { syncId, pdfs } = await withTexts(object);
    const library = await copyDigest(worker, object);
    expect((await storage(object)).rows).toBeGreaterThan(0);
    await worker.call(object, "endPdfTexts");
    expect(await storage(object)).toMatchObject(GONE);
    expect(await worker.call(object, "pdfTexts")).toEqual({ state: "off" });
    expect(await keep(object, syncId, pdfs[0]!)).toEqual({ state: "off" });
    expect(await copyDigest(worker, object)).toEqual(library);
    await worker.call(object, "endPdfTexts");

    const again = await worker.call<string>(object, "startPdfTexts");
    expect(again).not.toBe(syncId);
    expect(await keep(object, syncId, pdfs[0]!)).toEqual({ state: "off" });
    expect(await keep(object, again, pdfs[0]!)).toEqual({ state: "kept" });
    await expectTextsOf(object, [pdfs[0]!]);
  });

  test("a stop between the two steps of the purge leaves no text at the next start", async () => {
    const object = "stop in a purge";
    await withTexts(object);
    await worker.call(object, "stopInPurge");
    await expect(worker.call(object, "endPdfTexts")).rejects.toThrow(
      "between the two steps",
    );
    expect(await worker.call(object, "pdfTexts")).toEqual({ state: "off" });
    expect(await storage(object)).toMatchObject(GONE);
  });

  const SAMPLE_BYTES = 8;
  const SAMPLE_STEP = 256;
  const FRAME_START_BYTES = 64;

  const fileOf = (object: string) => worker.call<string>(object, "fileName");

  async function restartAndReadFile(file: string) {
    await worker.restart();
    const [path] = globSync(`**/${file}.sqlite`, { cwd: disk.path });
    const stored = join(disk.path, path!);
    using database = new DatabaseSync(stored);
    database.exec("pragma wal_checkpoint(truncate)");
    return readFileSync(stored);
  }

  async function restartAndCountSamplesOnDisk(
    parts: readonly Buffer[],
    {
      from = 0,
      file,
      beforeTexts = Buffer.alloc(0),
    }: {
      readonly from?: number;
      readonly file: string;
      readonly beforeTexts?: Buffer;
    },
  ) {
    const samples = new Set<string>();
    const starts = new Uint8Array(1 << 24);
    for (const part of parts)
      for (let at = from; at + SAMPLE_BYTES <= part.length; at += SAMPLE_STEP) {
        if (new Set(part.subarray(at, at + SAMPLE_BYTES)).size < 6) continue;
        samples.add(part.toString("latin1", at, at + SAMPLE_BYTES));
        starts[part.readUIntBE(at, 3)] = 1;
      }
    const samplesIn = (bytes: Buffer) => {
      const found = new Set<string>();
      for (let at = 0; at + SAMPLE_BYTES <= bytes.length; at++) {
        const start =
          (bytes[at]! << 16) | (bytes[at + 1]! << 8) | bytes[at + 2]!;
        if (starts[start] === 0) continue;
        const read = bytes.toString("latin1", at, at + SAMPLE_BYTES);
        if (samples.has(read)) found.add(read);
      }
      return found;
    };
    return samplesIn(await restartAndReadFile(file)).difference(
      samplesIn(beforeTexts),
    ).size;
  }

  async function withRandomTexts(object: string) {
    allowUploadsOfOtherBytes(pdfsInZotero());
    const { syncId, pdfs } = await withTexts(object);
    const sent: Buffer[] = [];
    const keepRandom = async (pdf: PdfHolder, sizes: readonly number[]) => {
      const parts = recordOfRandomBytes(sizes);
      sent.push(...parts);
      const md5 = createHash("md5").update(parts[0]!).digest("hex");
      expect(
        await keep(
          object,
          syncId,
          { ...pdf, md5 },
          { parts: parts.map(base64) },
        ),
      ).toEqual({ state: "kept" });
    };
    const replacedSizes = [60_000, 90_000, 30_000];
    for (const size of replacedSizes)
      for (const pdf of pdfs) await keepRandom(pdf, [size]);
    const partsOfStagedText = Array<number>(3).fill(
      Math.floor(HELD_LIMIT_BYTES * 0.36),
    );
    await keepRandom(pdfs[0]!, partsOfStagedText);
    const file = await fileOf(object);
    expect(await restartAndCountSamplesOnDisk(sent, { file })).toBeGreaterThan(
      1000,
    );
    return { sent, file };
  }

  test("endPdfTexts() leaves no byte of a text in the storage", async () => {
    const object = "bytes";
    const { sent, file } = await withRandomTexts(object);
    await worker.call(object, "endPdfTexts");
    expect(await storage(object)).toMatchObject(GONE);
    expect(await restartAndCountSamplesOnDisk(sent, { file })).toBe(0);
  });

  test("endPdfTexts() during a slice of the index leaves no byte of a text or of the index in the storage", async () => {
    const object = "bytes, index";
    await synced(object);
    const file = await fileOf(object);
    const beforeTexts = await restartAndReadFile(file);
    await worker.call(object, "writeEachCommit");
    await worker.call(object, "holdAlarms");
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const pdfs = pdfsInZotero();
    const page = () =>
      Array.from({ length: 200 }, () => randomBytes(6).toString("hex")).join(
        " ",
      );
    for (const pdf of pdfs)
      await keep(object, syncId, pdf, {
        parts: partsOf(...Array.from({ length: 200 }, page)).map(base64),
      });
    const chunks = new Set<string>();
    const readChunks = async () => {
      for (const chunk of await worker.call<string[]>(object, "pdfTextChunks"))
        chunks.add(chunk);
    };
    await readChunks();
    await worker.call(object, "holdConfirms");
    await worker.call(object, "releaseAlarms");
    for (let step = 0; step < 12; step++) {
      await answered("an index step", worker.call(object, "confirmHeld"));
      await readChunks();
      await worker.call(object, "passConfirm");
    }
    expect(await search(object, "word")).toMatchObject({
      index: { state: { _tag: "Building" } },
    });
    const purge = worker.call(object, "endPdfTexts");
    await worker.call(object, "releaseConfirms");
    await purge;
    expect(await storage(object)).toMatchObject(GONE);
    const sent = [...chunks].map((chunk) => Buffer.from(chunk, "base64"));
    expect(sent.length).toBeGreaterThan(100);
    expect(
      await restartAndCountSamplesOnDisk(sent, {
        from: FRAME_START_BYTES,
        file,
        beforeTexts,
      }),
    ).toBe(0);
  });

  test("endPdfTexts() waits for a page search that runs", async () => {
    const object = "purge during a search";
    const { pdfs } = await withTexts(object);
    await indexed(object);
    const [pdf] = pdfs as [PdfHolder];
    await worker.call(object, "holdReadsAfterCheck");
    const found = search(object, pdf.md5);
    await worker.call(object, "readHeld");
    const purge = worker.call(object, "endPdfTexts");
    await worker.call(object, "releaseReads");
    expect(await found).toMatchObject(pagesOf(pdf));
    await purge;
    expect(await storage(object)).toMatchObject(GONE);
    expect(await search(object, pdf.md5)).toEqual({ state: "off" });
  });

  test("a stop after the first bytes of a purge leaves no byte of a text after the next start", async () => {
    const object = "bytes, stop";
    const { sent, file } = await withRandomTexts(object);
    await worker.call(object, "alarmsEnded");
    await worker.call(object, "stopAt", { effect: "confirm", when: "after" });
    await expect(worker.call(object, "endPdfTexts")).rejects.toThrow(
      "after a confirm",
    );
    expect(await restartAndCountSamplesOnDisk(sent, { file })).toBeGreaterThan(
      0,
    );
    expect(await worker.call(object, "pdfTexts")).toEqual({ state: "off" });
    expect(await storage(object)).toMatchObject(GONE);
    expect(await restartAndCountSamplesOnDisk(sent, { file })).toBe(0);
  });

  test("a stop while the texts of another record version go leaves a file that opens with no text", async () => {
    const object = "other version, stop";
    await withRandomTexts(object);
    await worker.call(
      object,
      "changePdfTexts",
      "insert into pdfText (md5, version, pageCount, textPages, rules) with recursive n (i) as (select 1 union all select i + 1 from n where i < 200) select hex(randomblob(16)), 1, 1, 1, 1 from n",
    );
    await worker.call(
      object,
      "changePdfTexts",
      "update pdfText set version = version - 1",
    );
    await restart(object);
    await worker.call(object, "stopAt", { effect: "confirm", when: "after" });
    await expect(worker.call(object, "pdfTexts")).rejects.toThrow(
      "after a confirm",
    );
    expect(await worker.call(object, "pdfTexts")).toMatchObject({
      state: "on",
      texts: 0,
    });
    const [pdf] = pdfsInZotero() as [PdfHolder];
    const { syncId } = await worker.call<{ syncId: string }>(
      object,
      "pdfTexts",
    );
    expect(await keep(object, syncId, pdf)).toEqual({ state: "kept" });
    await expectTextsOf(object, [pdf]);
  });

  test("endPdfTexts() during a sync removes the texts, and the sync ends ready", async () => {
    const object = "purge during a sync";
    await withTexts(object);
    const apiKey = newApiKey();
    server.api.addKey(apiKey, READ_ALL_ACCESS);
    const hold = worker.holdKey(apiKey);
    try {
      await worker.call(object, "sync", { ...served, apiKey });
      await answered("the first request", hold.held);
      await answered("the purge", worker.call(object, "endPdfTexts"));
      expect(await storage(object)).toMatchObject(GONE);
    } finally {
      hold.release();
    }
    expect((await waitForEnd(worker, object)).state).toBe("ready");
    expect(await storage(object)).toMatchObject(GONE);
  });

  test("erase() removes the texts and the choice", async () => {
    const object = "erase";
    const { syncId, pdfs } = await withTexts(object);
    await worker.call(object, "erase");
    expect(await worker.call<number>(object, "storedRows")).toBe(0);
    await synced(object);
    expect(await worker.call(object, "pdfTexts")).toEqual({ state: "off" });
    expect(await keep(object, syncId, pdfs[0]!)).toEqual({ state: "off" });
  });

  const largeTextWithSmallChunks = () =>
    `${randomBytes(1_000).toString("hex")}${" word".repeat(4_000)}`;

  test.each([
    {
      name: "prepares its commit",
      stepsOf: (object: string) =>
        worker.call<number>(object, "preparationSteps"),
    },
    {
      name: "moves the chunks of its commit",
      stepsOf: async (object: string) =>
        (await worker.call<{ moves: number }>(object, "moveCalls")).moves,
    },
  ])(
    "endPdfTexts() while a sync $name leaves no byte of a text, and the sync leaves the whole library",
    async ({ name, stepsOf }) => {
      const object = `purge while a sync ${name}`;
      const { sent, file } = await withRandomTexts(object);
      await worker.call(object, "alarmsEnded");
      await restart(object);
      await worker.call(object, "writeEachCommit");
      await worker.call(object, "spillAbove", 16 * 1024);
      for (const [key, { data }] of server.api.user.items)
        if (typeof data.abstractNote === "string")
          server.api.user.updateItem(key, {
            abstractNote: largeTextWithSmallChunks(),
          });
      await worker.call(object, "holdConfirms");
      await worker.call(object, "sync", served);
      const steps = () => stepsOf(object);
      const pass = async () => {
        await answered("a pause", worker.call(object, "confirmHeld"));
        await worker.call(object, "passConfirm");
      };
      while ((await steps()) === 0) await pass();
      const purge = worker.call(object, "endPdfTexts");
      await pass();
      await pass();
      const stepsAtPurge = await steps();
      await worker.call(object, "releaseConfirms");
      await answered("the purge", purge);
      expect((await waitForEnd(worker, object)).state).toBe("ready");
      expect(await steps()).toBeGreaterThan(stepsAtPurge);
      expect(await storage(object)).toMatchObject(GONE);
      const library = await copyDigest(worker, object);
      await synced("no texts");
      expect(library).toEqual(await copyDigest(worker, "no texts"));
      expect(await restartAndCountSamplesOnDisk(sent, { file })).toBe(0);
    },
  );
});
