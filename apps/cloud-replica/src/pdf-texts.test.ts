import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { StoredPdfTexts } from "#__fixtures__/worker.ts";
import type {
  PdfHolder,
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
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { printedRecord } from "@zotlit/db/__fixtures__/pdf-page";
import { encodeRecord, RECORD_VERSION } from "@zotlit/db/pdf-record";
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
import { PDF_TEXT_RULES } from "#interface.ts";
import { HELD_LIMIT_BYTES, PDF_PART_BYTES } from "#limits.ts";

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

const md5Of = (text: string) => createHash("md5").update(text).digest("hex");

const pdfsInZotero = (): PdfHolder[] => {
  const { user, groups } = server.api;
  return [
    [user, PDFS - 1] as const,
    [groups.values().next().value!, 1] as const,
  ].flatMap(([{ ref, items }, count]) =>
    [...items.values()]
      .filter(
        ({ data }) =>
          data.contentType === "application/pdf" &&
          data.linkMode !== "linked_url" &&
          data.deleted !== 1 &&
          typeof data.parentItem === "string" &&
          items.get(data.parentItem)?.data.deleted !== 1,
      )
      .slice(0, count)
      .map(({ data: { key } }) => ({ library: ref, key, md5: md5Of(key) })),
  );
};

const base64 = (part: Uint8Array) => ({
  base64: Buffer.from(part).toString("base64"),
});

const partsOf = (words: string) =>
  encodeRecord(printedRecord([[words], [`${words} again`]])).map((part) =>
    deflateRawSync(part),
  );

const upload = (
  syncId: string,
  { md5, ...attachment }: PdfHolder,
  change: object = {},
) => ({
  syncId,
  recordVersion: RECORD_VERSION,
  md5,
  pageCount: 2,
  textPages: 2,
  attachments: [attachment],
  parts: partsOf(md5).map(base64),
  ...change,
});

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
    await keep(object, syncId, first!);
    await keep(object, syncId, second!, { textPages: 0, parts: [] });
    await restart(object);
    expect(await worker.call(object, "startPdfTexts")).toBe(syncId);
    const { bytes, ...state } = await worker.call<
      Extract<PdfTextState, { state: "on" }>
    >(object, "pdfTexts");
    expect(state).toEqual({ ...on, texts: 2, unindexed: 1 });
    expect(bytes).toBeGreaterThan(0);
  });

  test("missingPdfTexts() names the PDFs with no text, those with other bytes, and those that the copy does not have", async () => {
    const object = "missing";
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [held, changed, unread] = pdfsInZotero() as [
      PdfHolder,
      PdfHolder,
      PdfHolder,
    ];
    await keep(object, syncId, held);
    await keep(object, syncId, changed);
    const otherBytes = { ...changed, md5: md5Of("other bytes") };
    const noSuchKey = { ...held, key: "ZZZZZZZZ" };
    const otherUser = { ...unread, library: { type: "user", id: 43 } } as const;
    expect(
      await check(object, syncId, [
        held,
        otherBytes,
        unread,
        noSuchKey,
        otherUser,
      ]),
    ).toEqual({
      state: "checked",
      missing: [otherBytes, unread],
      notInCopy: [noSuchKey, otherUser],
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

  test("go after a sync when Zotero deletes the attachment, and at an upload when the attachment has other bytes", async () => {
    const object = "forget";
    const { syncId, pdfs } = await withTexts(object);
    const [deleted, trashed, changed, ...others] = pdfs as [
      PdfHolder,
      PdfHolder,
      PdfHolder,
      ...PdfHolder[],
    ];
    const longText = { ...trashed, md5: md5Of("long text") };
    await keep(object, syncId, longText, {
      parts: [base64(deflateRawSync(randomBytes(200_000)))],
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
    await synced(object);
    const syncId = await worker.call<string>(object, "startPdfTexts");
    const [first, copy] = pdfsInZotero() as [PdfHolder, PdfHolder];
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
      bomb: await keep(object, syncId, pdf, {
        parts: [base64(deflateRawSync(Buffer.alloc(PDF_PART_BYTES + 1)))],
      }),
      notDeflate: await keep(object, syncId, pdf, {
        parts: [base64(new TextEncoder().encode("no deflate"))],
      }),
      badKey: await keep(object, syncId, { ...pdf, key: "secret words" }),
    }).toEqual({
      off: { state: "off" },
      version: { state: "version" },
      notInCopy: { state: "not-in-copy" },
      bomb: { state: "too-large" },
      notDeflate: { state: "invalid-request", reason: PDF_TEXT_RULES.parts },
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

  async function restartAndCountSamplesOnDisk(parts: readonly Buffer[]) {
    await worker.restart();
    const samples = new Set<string>();
    const starts = new Uint8Array(1 << 24);
    for (const part of parts)
      for (let at = 0; at + SAMPLE_BYTES <= part.length; at += SAMPLE_STEP) {
        samples.add(part.toString("latin1", at, at + SAMPLE_BYTES));
        starts[part.readUIntBE(at, 3)] = 1;
      }
    const found = new Set<string>();
    for (const file of globSync("**/*.sqlite", {
      cwd: disk.path,
      exclude: (name) => name === "metadata.sqlite",
    })) {
      const path = join(disk.path, file);
      using database = new DatabaseSync(path);
      database.exec("pragma wal_checkpoint(truncate)");
      const bytes = readFileSync(path);
      for (let at = 0; at + SAMPLE_BYTES <= bytes.length; at++) {
        const start =
          (bytes[at]! << 16) | (bytes[at + 1]! << 8) | bytes[at + 2]!;
        if (starts[start] === 0) continue;
        const read = bytes.toString("latin1", at, at + SAMPLE_BYTES);
        if (samples.has(read)) found.add(read);
      }
    }
    return found.size;
  }

  async function withRandomTexts(object: string) {
    const { syncId, pdfs } = await withTexts(object);
    const sent: Buffer[] = [];
    const keepRandom = async (pdf: PdfHolder, sizes: readonly number[]) => {
      const parts = sizes.map((size) => deflateRawSync(randomBytes(size)));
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
      Math.floor(HELD_LIMIT_BYTES * 0.4),
    );
    await keepRandom(pdfs[0]!, partsOfStagedText);
    expect(await restartAndCountSamplesOnDisk(sent)).toBeGreaterThan(1000);
    return sent;
  }

  test("endPdfTexts() leaves no byte of a text in the storage", async () => {
    const object = "bytes";
    const sent = await withRandomTexts(object);
    await worker.call(object, "endPdfTexts");
    expect(await storage(object)).toMatchObject(GONE);
    expect(await restartAndCountSamplesOnDisk(sent)).toBe(0);
  });

  test("a stop after the first bytes of a purge leaves no byte of a text after the next start", async () => {
    const object = "bytes, stop";
    const sent = await withRandomTexts(object);
    await worker.call(object, "stopAt", { effect: "confirm", when: "after" });
    await expect(worker.call(object, "endPdfTexts")).rejects.toThrow(
      "after a confirm",
    );
    expect(await restartAndCountSamplesOnDisk(sent)).toBeGreaterThan(0);
    expect(await worker.call(object, "pdfTexts")).toEqual({ state: "off" });
    expect(await storage(object)).toMatchObject(GONE);
    expect(await restartAndCountSamplesOnDisk(sent)).toBe(0);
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
      const sent = await withRandomTexts(object);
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
      expect(await restartAndCountSamplesOnDisk(sent)).toBe(0);
    },
  );
});
