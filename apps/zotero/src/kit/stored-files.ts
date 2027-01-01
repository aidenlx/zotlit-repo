import { Context, Effect, Layer, Schema } from "effect";
import { around } from "monkey-around";

import { parseIndexedKey } from "@zotlit/zotero-types/keys";

export class FileDownloadFailed extends Schema.TaggedError<
  FileDownloadFailed,
  { readonly brand: unique symbol }
>()("FileDownloadFailed", { cause: Schema.Defect() }) {}

export interface StoredFile {
  readonly markedToDownload: Effect.Effect<boolean>;
  readonly librarySyncsFiles: Effect.Effect<boolean>;
  readonly downloading: Effect.Effect<boolean>;
  readonly percentDownloaded: Effect.Effect<number>;
  readonly download: Effect.Effect<"file" | "no file", FileDownloadFailed>;
}

export class StoredFiles extends Context.Service<
  StoredFiles,
  {
    readonly find: (
      indexedKey: string,
    ) => Effect.Effect<StoredFile | undefined>;
  }
>()("zotlit/zotero/StoredFiles") {}

async function findAttachment(
  indexedKey: string,
): Promise<Zotero.Item | undefined> {
  const parsed = parseIndexedKey(indexedKey);
  if (!parsed) return undefined;
  const libraryID =
    parsed.groupID === null
      ? Zotero.Libraries.userLibraryID
      : Zotero.Groups.getLibraryIDFromGroupID(parsed.groupID);
  if (libraryID === false) return undefined;
  const item = await Zotero.Items.getByLibraryAndKeyAsync(
    libraryID,
    parsed.key,
  );
  return item !== false && item.isStoredFileAttachment() ? item : undefined;
}

const isMarked = (item: Zotero.Item): boolean => {
  const { SYNC_STATE_TO_DOWNLOAD, SYNC_STATE_FORCE_DOWNLOAD } =
    Zotero.Sync.Storage.Local;
  return (
    item.attachmentSyncState === SYNC_STATE_TO_DOWNLOAD ||
    item.attachmentSyncState === SYNC_STATE_FORCE_DOWNLOAD
  );
};

const librarySyncsFiles = (item: Zotero.Item): boolean =>
  Zotero.Sync.Storage.Local.getEnabledForLibrary(item.libraryID);

/** Gives what Zotero's `Request.start` gives for these transfers. */
const together =
  (transfers: readonly StorageTransfer[]): StorageTransfer =>
  async (request) => {
    const result = new Zotero.Sync.Storage.Result();
    result.updateFromResults(
      await Promise.all(transfers.map((transfer) => transfer(request))),
    );
    return result;
  };

/**
 * Two downloads of one file at a time can give a file with wrong bytes. Zotero
 * 11 keeps this map, and its second download waits for the first one. Zotero 9
 * and 10 get the same here.
 */
class Downloads {
  #startedBeforePatch = false;

  patch(): () => void {
    const { Request } = Zotero.Sync.Storage;
    if (Request._runningDownloads) return () => {};
    this.#startedBeforePatch = Zotero.Sync.Runner.syncInProgress;
    const running = new Map<string, Promise<StorageResult | null>>();
    Request._runningDownloads = running;
    const waitFirst =
      (transfers: readonly StorageTransfer[]): StorageTransfer =>
      async (request) => {
        let before: Promise<StorageResult | null> | undefined;
        while ((before = running.get(request.name))) {
          const result = await before;
          if (result?.localChanges) return result;
        }
        const transfer = together(transfers)(request);
        running.set(
          request.name,
          transfer
            .catch(() => null)
            .finally(() => running.delete(request.name)),
        );
        return transfer;
      };
    const removeWait = around(Request.prototype, {
      start: (next) =>
        function (this: StorageRequest) {
          if (this.type === "download" && this._onStart)
            this._onStart = [waitFirst(this._onStart)];
          return next.call(this);
        },
    });
    return () => {
      removeWait();
      delete Request._runningDownloads;
    };
  }

  /**
   * Zotero looks for the file before it begins. In that time the user can change
   * the file or turn off file sync, and a sync can begin the same download. So
   * the checks are in the getter, which Zotero reads immediately before it
   * begins. They are not in a patch, because this call goes on after the
   * Companion stops.
   */
  async start(item: Zotero.Item): Promise<StorageResult> {
    const { Request, Result } = Zotero.Sync.Storage;
    const doNotBegin = new Error("This download must not begin");
    const mayInclude = () => this.mayInclude(item);
    let other: Promise<StorageResult | null> | undefined;
    const result = await Zotero.Sync.Runner.downloadFile(item, {
      get onStart() {
        other = Request._runningDownloads?.get(item.libraryKey);
        if (mayInclude() || !isMarked(item) || !librarySyncsFiles(item))
          throw doNotBegin;
        return undefined;
      },
    }).catch((error: unknown) => {
      if (error !== doNotBegin) throw error;
      return other ?? new Result();
    });
    if (result === false || result === null)
      throw new Error(
        "Zotero is offline, has no active file storage, or failed",
      );
    return result;
  }

  mayInclude(item: Zotero.Item): boolean {
    this.#startedBeforePatch &&= Zotero.Sync.Runner.syncInProgress;
    return (
      this.#startedBeforePatch ||
      Zotero.Sync.Storage.Request._runningDownloads?.has(item.libraryKey) ||
      Zotero.Sync.Storage.getItemDownloadProgress(item) !== false
    );
  }
}

const storedFile = (item: Zotero.Item, downloads: Downloads): StoredFile => ({
  markedToDownload: Effect.sync(() => isMarked(item)),
  librarySyncsFiles: Effect.sync(() => librarySyncsFiles(item)),
  downloading: Effect.sync(() => downloads.mayInclude(item)),
  percentDownloaded: Effect.sync(() => {
    const percent = Zotero.Sync.Storage.getItemDownloadProgress(item);
    return percent === false ? 0 : percent;
  }),
  download: Effect.tryPromise({
    try: async () => {
      const result = await downloads.start(item);
      return result.localChanges ? "file" : "no file";
    },
    catch: (cause) => FileDownloadFailed.make({ cause }),
  }),
});

export const layerStoredFiles = Layer.effect(
  StoredFiles,
  Effect.gen(function* () {
    const downloads = new Downloads();
    yield* Effect.acquireRelease(
      Effect.sync(() => downloads.patch()),
      (remove) => Effect.sync(remove),
    );
    return StoredFiles.of({
      find: Effect.fnUntraced(function* (indexedKey: string) {
        const item = yield* Effect.promise(() => findAttachment(indexedKey));
        return item && storedFile(item, downloads);
      }),
    });
  }),
);
