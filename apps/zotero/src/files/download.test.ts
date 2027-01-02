import { Effect, Layer, ManagedRuntime, Redacted } from "effect";
import { HttpApi } from "effect/http-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLIENT_VERSION_HEADER } from "@zotlit/cloud-contract";
import { CompanionApi } from "@zotlit/protocol";
import type { FileDownloadResponse } from "@zotlit/protocol";

vi.hoisted(() => vi.stubGlobal("Localization", class {}));

import { layerCompanionApi } from "#kit/companion-api.ts";
import { PaperDetails } from "#kit/paper-details.ts";
import { ZoteroPrefs } from "#kit/prefs.ts";
import { layerStoredFiles } from "#kit/stored-files.ts";
import { WalCheckpoint } from "#notify/freshness.ts";

const CLIENT_VERSION = "2.3.0";
const TOKEN = "test-token";
const PATHS = new Map<string, string>();
HttpApi.reflect(CompanionApi, {
  onGroup() {},
  onEndpoint({ endpoint }) {
    PATHS.set(endpoint.identifier, endpoint.path);
  },
});

const SYNC_STATE = {
  toUpload: 0,
  toDownload: 1,
  inSync: 2,
  forceUpload: 3,
  forceDownload: 4,
  inConflict: 5,
};
const { toDownload, forceDownload, inSync } = SYNC_STATE;

const PAPER = "PAPR2345";
const GROUP_PAPER = "GRPP2345g17";

const HEADERS = {
  "content-type": "application/json",
  [CLIENT_VERSION_HEADER]: CLIENT_VERSION,
  authorization: `Bearer ${TOKEN}`,
};

interface File {
  state: number;
  stored?: boolean;
  content?: "old" | "new" | "two downloads at a time";
}

type OnProgress = (percent: number) => void;

type Storage = (onProgress: OnProgress) => Promise<"file" | "no file">;

let files: Record<string, File>;
let storage: Storage;
let asked: string[];
let offline: boolean;
let syncsFiles: boolean;
let syncInProgress: boolean;
let downloadBySync: (key: string) => Promise<unknown>;
let requestStart: unknown;

const startOfRequests = (): unknown =>
  Object.getOwnPropertyDescriptor(
    Zotero.Sync.Storage.Request.prototype,
    "start",
  )?.value;
/** What Zotero does between a call to download a file and its request. */
let lookForFile: Promise<void>;
let writeChanges: Effect.Effect<void>;
let written: number | undefined;
let runtime: ManagedRuntime.ManagedRuntime<never, never>;

const zoteroStarts = (version: 9 | 11) => {
  files = {};
  storage = async () => "file";
  asked = [];
  offline = false;
  lookForFile = Promise.resolve();
  syncsFiles = true;
  syncInProgress = false;
  writeChanges = Effect.void;
  class Result {
    localChanges = false;
    updateFromResults(results: readonly Result[]) {
      this.localChanges = results.some(({ localChanges }) => localChanges);
    }
  }
  const progress: Record<string, number> = {};
  type Begin = (request: Request) => Promise<Result>;
  class Request {
    declare static _runningDownloads?: Map<string, Promise<Result | null>>;
    readonly type = "download";
    readonly name: string;
    _onStart: Begin[];
    constructor(name: string, ...onStart: Begin[]) {
      this.name = name;
      this._onStart = onStart;
    }
    async start() {
      const running: Map<string, Promise<Result | null>> = version === 11
        ? Request._runningDownloads!
        : new Map<string, never>();
      let before: Promise<Result | null> | undefined;
      while ((before = running.get(this.name))) {
        const result = await before;
        if (result?.localChanges) return result;
      }
      const transfer = Promise.all(
        this._onStart.map((begin) => begin(this)),
      ).then((results) => {
        const result = new Result();
        result.updateFromResults(results);
        return result;
      });
      running.set(
        this.name,
        transfer.catch(() => null).finally(() => running.delete(this.name)),
      );
      try {
        return await transfer;
      } finally {
        delete progress[this.name];
      }
    }
  }
  if (version === 11) Request._runningDownloads = new Map();
  type FoundItem = Exclude<ReturnType<typeof itemOf>, false>;
  const itemOf = (libraryID: number, key: string) => {
    const file = files[libraryID === 1 ? key : `${key}g17`];
    return file
      ? {
          key,
          libraryKey: `${libraryID}/${key}`,
          libraryID,
          isStoredFileAttachment: () => file.stored ?? true,
          get attachmentSyncState() {
            return files[libraryID === 1 ? key : `${key}g17`]!.state;
          },
          file,
        }
      : false;
  };
  const writing = new Set<string>();
  const download = (
    { key, libraryKey, file }: FoundItem,
    ...onStart: Begin[]
  ) => {
    const transfer = async () => {
      asked.push(key);
      const overlaps = writing.has(key);
      writing.add(key);
      const found = await storage((percent) => {
        progress[libraryKey] = percent;
      }).finally(() => writing.delete(key));
      file.state = inSync;
      const result = new Result();
      if (found === "file") {
        file.content = overlaps ? "two downloads at a time" : "new";
        result.localChanges = true;
      }
      return result;
    };
    return new Request(libraryKey, transfer, ...onStart).start();
  };
  downloadBySync = (key) => download(itemOf(1, key) as FoundItem);
  vi.stubGlobal("Zotero", {
    debug: () => {},
    Profile: { dir: "/profile" },
    DataDirectory: { dir: "/data" },
    File: { pathToFileURI: (path: string) => `file://${path}` },
    Server: { Endpoints: {} },
    Libraries: { userLibraryID: 1 },
    Groups: {
      getLibraryIDFromGroupID: (id: number) => (id === 17 ? 2 : false),
    },
    Items: {
      getByLibraryAndKeyAsync: async (libraryID: number, key: string) =>
        itemOf(libraryID, key),
    },
    Sync: {
      Storage: {
        Result,
        Request,
        getItemDownloadProgress: ({ libraryKey }: FoundItem) =>
          progress[libraryKey] ?? false,
        Local: {
          SYNC_STATE_TO_DOWNLOAD: toDownload,
          SYNC_STATE_FORCE_DOWNLOAD: forceDownload,
          getEnabledForLibrary: () => syncsFiles,
        },
      },
      Runner: {
        get syncInProgress() {
          return syncInProgress;
        },
        downloadFile: async (
          item: FoundItem,
          callbacks: { onStart?: Begin } = {},
        ) => {
          if (offline) return false;
          await lookForFile;
          const { onStart } = callbacks;
          return download(item, ...(onStart ? [onStart] : []));
        },
      },
    },
  });
  requestStart = startOfRequests();
};

const companionStarts = async () => {
  runtime = ManagedRuntime.make(
    layerCompanionApi(CLIENT_VERSION).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerStoredFiles,
          Layer.mock(PaperDetails, {
            complete: () => Effect.never,
            undo: () => Effect.never,
          }),
          Layer.mock(WalCheckpoint, {
            writeChanges: Effect.suspend(() => writeChanges),
          }),
          Layer.mock(ZoteroPrefs, {
            read: () => undefined,
            companionToken: Effect.succeed(Redacted.make(TOKEN)),
          }),
        ),
      ),
    ),
  );
  await runtime.context();
};

beforeEach(async () => {
  vi.useFakeTimers();
  zoteroStarts(11);
  await companionStarts();
});

afterEach(async () => {
  await runtime.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const post = (
  keys: readonly string[],
  { start = true, headers = HEADERS } = {},
) =>
  new Zotero.Server.Endpoints[PATHS.get("download")!]!().init({
    headers,
    data: { files: keys, start },
  });

async function ask(key: string, options?: { start: boolean }) {
  const answer = post([key], options);
  await vi.advanceTimersByTimeAsync(1000);
  const [status, , body] = (await answer) as [number, string, string];
  expect(status).toBe(200);
  return (JSON.parse(body) as FileDownloadResponse).downloading;
}

const DONE: FileDownloadResponse["downloading"] = [];
const coming = (percent: number) => [{ key: PAPER, percent }];

it.each(["toDownload", "forceDownload"] as const)(
  "downloads a file that Zotero marked (%s)",
  async (state) => {
    files[PAPER] = { state: SYNC_STATE[state], content: "old" };
    expect(await ask(PAPER)).toEqual(DONE);
    expect(files[PAPER]).toEqual({ state: inSync, content: "new" });
  },
);

it("finds the file of a group library", async () => {
  files[GROUP_PAPER] = { state: toDownload };
  expect(await ask(GROUP_PAPER)).toEqual(DONE);
  expect(files[GROUP_PAPER].content).toBe("new");
});

it("asks the storage one time for a file that it does not have", async () => {
  files[PAPER] = { state: toDownload, content: "old" };
  storage = async () => "no file";
  expect(await ask(PAPER)).toEqual(DONE);
  expect(await ask(PAPER)).toEqual(DONE);
  expect(asked).toEqual([PAPER]);
});

it("gives the percentage, and starts one download for two requests", async () => {
  files[PAPER] = { state: toDownload };
  const download = Promise.withResolvers<"file">();
  let report: OnProgress;
  storage = (onProgress) => {
    report = onProgress;
    return download.promise;
  };
  expect(await ask(PAPER)).toEqual(coming(0));
  report!(30);
  expect(await ask(PAPER)).toEqual(coming(30));
  expect(await ask(PAPER)).toEqual(coming(30));

  await vi.advanceTimersByTimeAsync(60_000);
  download.resolve("file");
  expect(await ask(PAPER)).toEqual(DONE);
  expect(asked).toEqual([PAPER]);
});

it.each(["is offline", "gets an error"])(
  "keeps the file and tries again for the next request when Zotero %s",
  async (why) => {
    files[PAPER] = { state: forceDownload, content: "old" };
    offline = why === "is offline";
    storage = async () => {
      throw new Error("500");
    };
    expect(await ask(PAPER)).toEqual(DONE);
    expect(files[PAPER]).toEqual({ state: forceDownload, content: "old" });

    offline = false;
    storage = async () => "file";
    expect(await ask(PAPER)).toEqual(DONE);
    expect(files[PAPER].content).toBe("new");
  },
);

it("starts a download only for the request that wants one", async () => {
  files[PAPER] = { state: toDownload };
  const download = Promise.withResolvers<"file">();
  storage = () => download.promise;
  expect(await ask(PAPER)).toEqual(coming(0));
  download.reject(new Error("500"));
  await vi.advanceTimersByTimeAsync(1);
  expect(await ask(PAPER, { start: false })).toEqual(DONE);
  expect(asked).toEqual([PAPER]);

  storage = async () => "file";
  expect(await ask(PAPER)).toEqual(DONE);
  expect(files[PAPER].content).toBe("new");
});

it("has Zotero write its database file before it tells that a download ended", async () => {
  files[PAPER] = { state: toDownload };
  writeChanges = Effect.sync(() => {
    written = files[PAPER]!.state;
  });
  expect(await ask(PAPER)).toEqual(DONE);
  expect(written).toBe(inSync);
});

it("downloads nothing when Zotero syncs no files", async () => {
  files[PAPER] = { state: toDownload };
  syncsFiles = false;
  expect(await ask(PAPER)).toEqual(DONE);
  expect(asked).toEqual([]);
});

it.each(["toUpload", "inSync", "forceUpload", "inConflict"] as const)(
  "never replaces a file in the sync state %s",
  async (state) => {
    files[PAPER] = { state: SYNC_STATE[state], content: "old" };
    expect(await ask(PAPER)).toEqual(DONE);
    expect(asked).toEqual([]);
  },
);

it("downloads no linked file and no unknown key", async () => {
  files[PAPER] = { state: toDownload, stored: false };
  for (const key of [PAPER, "NNNN2345", "PAPR2345g99"])
    expect(await ask(key)).toEqual(DONE);
  expect(asked).toEqual([]);
});

it("downloads a file that the sync from before the Companion left (Zotero 9)", async () => {
  await runtime.dispose();
  zoteroStarts(9);
  files[PAPER] = { state: toDownload };
  syncInProgress = true;
  await companionStarts();
  expect(await ask(PAPER)).toEqual(coming(0));
  expect(asked).toEqual([]);
  syncInProgress = false;
  expect(await ask(PAPER)).toEqual(DONE);
  expect(files[PAPER].content).toBe("new");
});

describe.each([9, 11] as const)("a download of Zotero %i itself", (version) => {
  let download: PromiseWithResolvers<"file" | "no file">;
  let report: OnProgress;

  beforeEach(async () => {
    await runtime.dispose();
    zoteroStarts(version);
    files[PAPER] = { state: toDownload, content: "old" };
    download = Promise.withResolvers();
    storage = (onProgress) => {
      report = onProgress;
      return download.promise;
    };
  });

  it("is waited for from before its first byte", async () => {
    await companionStarts();
    void downloadBySync(PAPER);
    expect(await ask(PAPER)).toEqual(coming(0));
    report(40);
    expect(await ask(PAPER)).toEqual(coming(40));
    download.resolve("file");
    expect(await ask(PAPER)).toEqual(DONE);
    expect(asked).toEqual([PAPER]);
  });

  it.each(["no file", "an error"])(
    "is not repeated when it gets %s",
    async (result) => {
      await companionStarts();
      const own = downloadBySync(PAPER).catch(() => null);
      expect(await ask(PAPER)).toEqual(coming(0));
      if (result === "no file") download.resolve("no file");
      else download.reject(new Error("500"));
      files[PAPER]!.state = SYNC_STATE.forceUpload;
      await own;
      expect(await ask(PAPER)).toEqual(DONE);
      expect(asked).toEqual([PAPER]);
    },
  );

  it("waits for the download that the Companion began", async () => {
    await companionStarts();
    expect(await ask(PAPER)).toEqual(coming(0));
    const own = downloadBySync(PAPER);
    download.resolve("file");
    await own;
    expect(await ask(PAPER)).toEqual(DONE);
    expect(asked).toEqual([PAPER]);
    expect(files[PAPER]!.content).toBe("new");
  });

  const UPLOADS_FIRST = {
    state: SYNC_STATE.forceUpload,
    content: "old",
  } as const;

  it.each<[after: string, change: () => Promise<void> | void]>([
    ["the mark goes away", () => void (files[PAPER] = { ...UPLOADS_FIRST })],
    ["the user turns off file sync", () => void (syncsFiles = false)],
    [
      "the Companion starts again and the mark goes away",
      async () => {
        await runtime.dispose();
        await companionStarts();
        files[PAPER] = { ...UPLOADS_FIRST };
      },
    ],
    [
      "the Companion stops and the user turns off file sync",
      async () => {
        await runtime.dispose();
        syncsFiles = false;
      },
    ],
  ])(
    "does not begin when %s while Zotero looks for the file",
    async (_after, change) => {
      await companionStarts();
      const looked = Promise.withResolvers<void>();
      lookForFile = looked.promise;
      expect(await ask(PAPER)).toEqual(coming(0));
      await change();
      looked.resolve();
      await vi.advanceTimersByTimeAsync(1000);
      expect(asked).toEqual([]);
      expect(files[PAPER]!.content).toBe("old");
    },
  );

  it("does not begin after another one that fails", async () => {
    await companionStarts();
    const looked = Promise.withResolvers<void>();
    lookForFile = looked.promise;
    expect(await ask(PAPER)).toEqual(coming(0));
    const own = downloadBySync(PAPER).catch(() => null);
    looked.resolve();
    await vi.advanceTimersByTimeAsync(1);
    download.reject(new Error("500"));
    await own;
    expect(await ask(PAPER, { start: false })).toEqual(DONE);
    expect(asked).toEqual([PAPER]);
  });

  it("is not repeated by a request from before the Companion started again", async () => {
    await companionStarts();
    const looked = Promise.withResolvers<void>();
    lookForFile = looked.promise;
    expect(await ask(PAPER)).toEqual(coming(0));
    void downloadBySync(PAPER);
    await vi.advanceTimersByTimeAsync(1);
    report(62);
    await runtime.dispose();
    await companionStarts();
    looked.resolve();
    expect(await ask(PAPER, { start: false })).toEqual(coming(62));
    expect(asked).toEqual([PAPER]);
  });

  it("is waited for when it gives its first byte while Zotero looks for the file", async () => {
    void downloadBySync(PAPER);
    await companionStarts();
    const looked = Promise.withResolvers<void>();
    lookForFile = looked.promise;
    expect(await ask(PAPER)).toEqual(coming(0));
    report(10);
    looked.resolve();
    expect(await ask(PAPER, { start: false })).toEqual(coming(10));
    download.resolve("file");
    expect(await ask(PAPER, { start: false })).toEqual(DONE);
    expect(asked).toEqual([PAPER]);
  });

  it("is waited for when the Companion that began it was started again", async () => {
    await companionStarts();
    expect(await ask(PAPER)).toEqual(coming(0));
    report(36);
    await runtime.dispose();
    writeChanges = Effect.sync(() => {
      written = files[PAPER]!.state;
    });
    written = undefined;
    await companionStarts();
    expect(await ask(PAPER, { start: false })).toEqual(coming(36));
    download.resolve("file");
    expect(await ask(PAPER, { start: false })).toEqual(DONE);
    expect(written).toBe(inSync);
    expect(asked).toEqual([PAPER]);
  });

  it("is waited for when a sync began it before the Companion", async () => {
    syncInProgress = true;
    void downloadBySync(PAPER);
    await companionStarts();
    expect(await ask(PAPER)).toEqual(coming(0));
    download.resolve("file");
    await vi.advanceTimersByTimeAsync(1);
    syncInProgress = false;
    expect(await ask(PAPER)).toEqual(DONE);
    expect(asked).toEqual([PAPER]);

    syncInProgress = true;
    files[PAPER]!.state = toDownload;
    expect(await ask(PAPER)).toEqual(DONE);
    expect(asked).toEqual([PAPER, PAPER]);
  });

  it("is waited for when it gave its first byte before the Companion began", async () => {
    void downloadBySync(PAPER);
    await vi.advanceTimersByTimeAsync(1);
    report(10);
    await companionStarts();
    expect(await ask(PAPER)).toEqual(coming(10));
    download.resolve("file");
    expect(await ask(PAPER)).toEqual(DONE);
    expect(asked).toEqual([PAPER]);
  });

  it("is as before after the Companion stops", async () => {
    await companionStarts();
    expect(startOfRequests() === requestStart).toBe(version === 11);
    await runtime.dispose();
    expect(Zotero.Server.Endpoints).toEqual({});
    expect(startOfRequests()).toBe(requestStart);
    expect("_runningDownloads" in Zotero.Sync.Storage.Request).toBe(
      version === 11,
    );
  });
});
