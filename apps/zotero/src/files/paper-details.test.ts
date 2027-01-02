import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  COMPLETE_PAPER_DETAILS_PATH,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
  sourceIdFromUris,
  UNDO_PAPER_DETAILS_PATH,
} from "@zotlit/protocol";
import type { PaperDetailsSource } from "@zotlit/protocol";

vi.hoisted(() => vi.stubGlobal("Localization", class {}));

import { layerPaperDetailsRequests } from "./paper-details.ts";

import { layerZoteroEnv } from "#kit/env.ts";
import { layerZoteroFiles } from "#kit/files.ts";
import { layerPaperDetails } from "#kit/paper-details.ts";
import { layerZoteroServer } from "#kit/server.ts";
import { WalCheckpoint } from "#notify/freshness.ts";

const DOI = "10.3389/frai.2024.1447171";
const FROM_FILE: PaperDetailsSource = { source: "file" };
const FROM_DOI: PaperDetailsSource = { source: "identifier", text: DOI };
const FROM_TITLE: PaperDetailsSource = { source: "title", title: "Typed" };

const ROW_FAILED = 3;
const ROW_SUCCEEDED = 4;

const STRINGS = {
  "recognizePDF.noMatches": "未找到匹配的参考文献",
  "recognizePDF.noOCR": "PDF 不包含 OCR 文本",
  "recognizePDF.couldNotRead": "无法从文档中读取文本",
  "recognizePDF.fileNotFound": "文件未找到",
  "general.error": "错误",
};
type Message = keyof typeof STRINGS;

let items: Map<number, Item>;
let clock: number;
let offline: boolean;
let renames: boolean;
let recognition: () => Promise<Message | "recognized" | "not renamed">;
let rows: number[];
let recognizedPapers: Map<Item, { title: string; filename: string }>;
let written: boolean;
let runtime: ManagedRuntime.ManagedRuntime<never, never>;

class Item {
  readonly id = items.size + 1;
  readonly key: string;
  readonly itemType: string;
  libraryID = 1;
  parentItemID: number | false = false;
  dateModified = "";
  editable = true;
  contentType = "";
  attachmentFilename = "";
  creators: Zotero.CreatorJSON[] = [];
  collections: number[] = [];
  readonly fields: Record<string, string> = {};

  constructor(itemType: string, key = `PAPR234${items.size + 1}`) {
    this.itemType = itemType;
    this.key = key;
    items.set(this.id, this);
  }
  get parentItem(): Item | undefined {
    return this.parentItemID === false
      ? undefined
      : items.get(this.parentItemID);
  }
  #children(type: string) {
    return [...items.values()]
      .filter((child) => child.parentItemID === this.id)
      .filter((child) => child.itemType === type)
      .map(({ id }) => id);
  }
  isTopLevelItem = () => this.parentItemID === false;
  isPDFAttachment = () => this.contentType === "pdf";
  isEPUBAttachment = () => this.contentType === "epub";
  isEditable = () => this.editable;
  numAttachments = () => this.#children("attachment").length;
  getAttachments = () => this.#children("attachment");
  getNotes = () => this.#children("note");
  getCollections = () => [...this.collections];
  setCollections = (ids: number[]) => void (this.collections = ids);
  getCreatorsJSON = () => this.creators;
  getField = (name: string) => this.fields[name] ?? "";
  setField = (name: string, value: string) => void (this.fields[name] = value);
  save = async () => {
    clock += 1;
    this.dateModified = `2027-01-02 00:00:${String(clock).padStart(2, "0")}`;
    if (!this.isTopLevelItem()) this.collections = [];
  };
  saveTx = () => this.save();
  erase = async () => void items.delete(this.id);
  renameAttachmentFile = async (name: string) => {
    this.attachmentFilename = name;
    return true;
  };
  setAutoAttachmentTitle = () => this.setField("title", "PDF");
}

const foundPaper = (collections: number[] = []) => {
  const paper = new Item("journalArticle");
  paper.setField("title", "AI in policy-making");
  paper.setField("date", "2024-10-30");
  paper.setField("publicationTitle", "Frontiers");
  paper.creators = [
    { creatorType: "author", firstName: "Tamar", lastName: "Gur" },
    { creatorType: "author", name: "WHO" },
  ];
  paper.collections = collections;
  return paper;
};

const fileIn = (key: string, libraryID = 1) => {
  const file = new Item("attachment", key);
  file.libraryID = libraryID;
  file.contentType = "pdf";
  file.attachmentFilename = "scan.pdf";
  file.collections = [7];
  file.setField("title", "scan");
  return file;
};

const zoteroStarts = () => {
  items = new Map();
  clock = 0;
  offline = false;
  renames = true;
  recognition = async () => "recognized";
  rows = [];
  recognizedPapers = new Map();
  written = false;
  type Listener = (row: _ZoteroTypes.ProgressRow) => void;
  const listeners = new Set<Listener>();
  const recognize = async (file: Item) => {
    rows.push(file.id);
    const result = await recognition();
    if (result === "recognized" || result === "not renamed") {
      const { attachmentFilename: filename } = file;
      const paper = foundPaper(file.getCollections());
      await paper.save();
      file.parentItemID = paper.id;
      await file.save();
      if (result === "recognized") {
        recognizedPapers.set(paper, {
          title: file.getField("title"),
          filename,
        });
        await file.renameAttachmentFile("Gur - 2024.pdf");
        file.setAutoAttachmentTitle();
      }
    }
    for (const listener of listeners)
      listener(
        result === "recognized"
          ? { id: file.id, status: ROW_SUCCEEDED, message: "" }
          : {
              id: file.id,
              status: ROW_FAILED,
              message:
                STRINGS[result === "not renamed" ? "general.error" : result],
            },
      );
  };
  class Search {
    #identifier: Record<string, string> = {};
    setIdentifier = (identifier: Record<string, string>) =>
      void (this.#identifier = identifier);
    getTranslators = async () => [];
    setTranslator = () => {};
    setHandler = () => {};
    translate = async ({ collections }: { collections: number[] }) => {
      if (this.#identifier.DOI !== DOI)
        throw new Error("No items returned from any translator");
      const paper = foundPaper(collections);
      await paper.save();
      return [paper];
    };
  }
  const itemOf = (libraryID: number, key: string) =>
    items
      .values()
      .find((item) => item.libraryID === libraryID && item.key === key) ??
    false;
  vi.stubGlobal("Services", {
    io: {
      get offline() {
        return offline;
      },
    },
  });
  vi.stubGlobal("Zotero", {
    Profile: { dir: "/profile" },
    DataDirectory: { dir: "/data" },
    File: { pathToFileURI: (path: string) => `file://${path}` },
    Server: { Endpoints: {} },
    getString: (name: Message) => STRINGS[name],
    Libraries: { userLibraryID: 1 },
    Groups: {
      getLibraryIDFromGroupID: (id: number) => (id === 17 ? 2 : false),
    },
    Item,
    Items: {
      get: (ids: number[]) => ids.map((id) => items.get(id)!),
      getByLibraryAndKeyAsync: async (libraryID: number, key: string) =>
        itemOf(libraryID, key),
    },
    DB: { executeTransaction: (run: () => Promise<unknown>) => run() },
    Utilities: {
      extractIdentifiers: (text: string) =>
        text.startsWith("10.") ? [{ DOI: text }] : [],
    },
    Translate: { Search },
    Attachments: {
      shouldAutoRenameAttachment: () => renames,
      getFileBaseNameFromItem: (paper: Item) => paper.getField("title"),
      getCorrectFileExtension: () => "pdf",
    },
    ProgressQueue: { ROW_FAILED, ROW_SUCCEEDED },
    ProgressQueues: {
      get: () => ({
        addListener: (_name: string, listener: Listener) =>
          listeners.add(listener),
        removeListener: (_name: string, listener: Listener) =>
          listeners.delete(listener),
        getTotal: () => rows.length,
        deleteRow: (id: number) =>
          void (rows = rows.filter((row) => row !== id)),
        cancel: () => void (rows = []),
      }),
    },
    RecognizeDocument: {
      recognizeItems: async ([file]: [Item]) => {
        await recognize(file);
        if (rows.length > 0) await new Promise(() => {});
      },
      canUnrecognize: (paper: Item) => recognizedPapers.has(paper),
      unrecognize: async (paper: Item) => {
        const { title, filename } = recognizedPapers.get(paper)!;
        const [file] = paper.getAttachments().map((id) => items.get(id)!);
        file!.attachmentFilename = filename;
        file!.setField("title", title);
        file!.parentItemID = false;
        file!.setCollections(paper.getCollections());
        await paper.erase();
      },
    },
  });
};

const companionStarts = async () => {
  runtime = ManagedRuntime.make(
    layerPaperDetailsRequests.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerZoteroServer,
          layerPaperDetails,
          layerZoteroFiles,
          layerZoteroEnv,
          Layer.mock(WalCheckpoint, {
            writeChanges: Effect.sync(() => {
              written = true;
            }),
          }),
        ),
      ),
    ),
  );
  await runtime.context();
};

let file: Item;

beforeEach(async () => {
  zoteroStarts();
  file = fileIn("FGRE2345");
  await companionStarts();
});

afterEach(async () => {
  await runtime.dispose();
  vi.unstubAllGlobals();
});

async function post(path: string, data: unknown): Promise<unknown> {
  const answer = await new Zotero.Server.Endpoints[path]!().init({
    headers: {
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      [SOURCE_ID_HEADER]: sourceIdFromUris("file:///profile", "file:///data"),
    },
    data,
  });
  return typeof answer === "number" ? answer : JSON.parse(answer[2]);
}

const complete = (from: PaperDetailsSource, attachmentKey = "FGRE2345") =>
  post(COMPLETE_PAPER_DETAILS_PATH, { attachmentKey, from });
const undo = (attachmentKey = "FGRE2345") =>
  post(UNDO_PAPER_DETAILS_PATH, { attachmentKey });

const failed = (reason: string) => ({ status: "failed", reason });
const REFUSED = { status: "refused", reason: "changed-or-expired" };
const library = () => [...items.values()];

describe.each([
  { way: "the text of the file", from: FROM_FILE, filename: "Gur - 2024.pdf" },
  { way: "a DOI", from: FROM_DOI, filename: "AI in policy-making.pdf" },
])("details from $way", ({ from, filename }) => {
  it("puts the file under the paper, and undo takes it back", async () => {
    expect(await complete(from)).toEqual({
      status: "done",
      attachmentKey: "FGRE2345",
      filename,
      renamed: true,
      canUndo: true,
      parent: {
        key: file.parentItem!.key,
        itemType: "journalArticle",
        title: "AI in policy-making",
        creators: [
          { creatorType: "author", firstName: "Tamar", lastName: "Gur" },
          { creatorType: "author", firstName: "", lastName: "WHO" },
        ],
        date: "2024-10-30",
        publicationTitle: "Frontiers",
      },
    });
    expect(file.parentItem!.collections).toEqual([7]);
    expect(written).toBe(true);

    written = false;
    expect(await undo()).toEqual({
      status: "undone",
      attachmentKey: "FGRE2345",
      filename: "scan.pdf",
    });
    expect(library()).toEqual([file]);
    expect(file.getField("title")).toBe("scan");
    expect(file.collections).toEqual([7]);
    expect(written).toBe(true);
    expect(await undo()).toEqual(REFUSED);
  });

  it("needs a network", async () => {
    offline = true;
    expect(await complete(from)).toEqual(failed("offline"));
    expect(rows).toEqual([]);
  });
});

it("gives the key of a paper in a group library", async () => {
  const groupFile = fileIn("GRPP2345", 2);
  expect(await complete(FROM_FILE, "GRPP2345g17")).toMatchObject({
    status: "done",
    parent: { key: `${groupFile.parentItem!.key}g17` },
  });
});

it("makes a document of a title, with no network", async () => {
  offline = true;
  expect(await complete(FROM_TITLE)).toMatchObject({
    filename: "Typed.pdf",
    canUndo: true,
    parent: { itemType: "document", title: "Typed" },
  });
  expect(await undo()).toMatchObject({ status: "undone" });
  expect(library()).toEqual([file]);
});

it("leaves the file extension out of a title", async () => {
  expect(await complete({ source: "title", title: "scan.pdf" })).toMatchObject({
    parent: { title: "scan" },
  });
});

it("tells that Zotero did not rename the file", async () => {
  renames = false;
  expect(await complete(FROM_DOI)).toMatchObject({
    filename: "scan.pdf",
    renamed: false,
  });
  expect(await undo()).toMatchObject({ status: "undone" });
});

it("gives the paper when Zotero fails only to rename the file", async () => {
  recognition = async () => "not renamed";
  expect(await complete(FROM_FILE)).toMatchObject({
    status: "done",
    renamed: false,
    canUndo: false,
  });
});

it.each<[Message, string]>([
  ["recognizePDF.noMatches", "no-match"],
  ["recognizePDF.noOCR", "no-text"],
  ["recognizePDF.couldNotRead", "unreadable"],
  ["recognizePDF.fileNotFound", "file-missing"],
  ["general.error", "error"],
])("reads the message %s as %s", async (message, reason) => {
  recognition = async () => message;
  expect(await complete(FROM_FILE)).toEqual(failed(reason));
  expect(library()).toEqual([file]);
});

it("leaves no row that makes Zotero open its window, and keeps the rows of other files", async () => {
  await complete(FROM_FILE);
  expect(rows).toEqual([]);

  const other = fileIn("QTHR2345");
  const next = fileIn("NEXT2345");
  rows = [other.id];
  await complete(FROM_FILE, next.key);
  expect(rows).toEqual([other.id]);
});

it.each([
  ["10.9999/unknown", "no-match"],
  ["hello", "no-identifier"],
])("makes no paper of the identifier %s", async (text, reason) => {
  expect(await complete({ source: "identifier", text })).toEqual(
    failed(reason),
  );
  expect(library()).toEqual([file]);
});

it.each<[string, () => void]>([
  ["read-only", () => (file.editable = false)],
  ["has-parent", () => (file.parentItemID = foundPaper().id)],
  ["not-pdf-or-epub", () => (file.contentType = "html")],
  ["not-in-library", () => items.clear()],
])("refuses a file that is %s", async (reason, change) => {
  change();
  const before = library();
  for (const from of [FROM_FILE, FROM_DOI, FROM_TITLE])
    expect(await complete(from)).toEqual(failed(reason));
  expect(library()).toEqual(before);
});

it("makes one paper for two requests at a time", async () => {
  const answers = await Promise.all([
    complete(FROM_TITLE),
    complete(FROM_TITLE),
  ]);
  expect(answers).toEqual([
    expect.objectContaining({ status: "done" }),
    failed("has-parent"),
  ]);
  expect(library()).toEqual([file, file.parentItem]);
});

it.each<[string, (paper: Item) => unknown]>([
  ["the paper changed", (paper) => paper.save()],
  [
    "the paper has another file",
    (paper) => (fileIn("QTHR2345").parentItemID = paper.id),
  ],
  [
    "the paper has a new note",
    async (paper) => {
      const note = new Item("note");
      note.parentItemID = paper.id;
      await note.save();
    },
  ],
  [
    "Zotero started again",
    async () => {
      await runtime.dispose();
      await companionStarts();
    },
  ],
])("refuses the undo when %s", async (_why, change) => {
  await complete(FROM_DOI);
  await change(file.parentItem!);
  expect(await undo()).toEqual(REFUSED);
  expect(file.parentItem).toBeDefined();
});
