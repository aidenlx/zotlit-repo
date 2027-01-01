// Zotero host extensions derived from Zotero 9.0.3 and Zotero 10 sources.
// Sources: xpcom/sync/syncRunner.js,
// xpcom/storage/{storageLocal,storageRequest,storageResult,webdav}.js,
// preferences/preferences_sync.jsx, xpcom/reader.js, xpcom/pluginAPI/menuManager.js.
// Zotero 10 OSKeyStore: xpcom/osKeyStore.js at 7371c34cab8819b44df8d2ca8aaa1c914ea95b1e.
// Credit: Corporation for Digital Scholarship, AGPL-3.0-or-later.
declare global {
  namespace Zotero {
    namespace Profile {
      const dir: string;
    }
    const OSKeyStore: ZoteroOSKeyStore | undefined;
  }

  interface ZoteroSync {
    Runner: {
      getStorageController(mode: "webdav"): WebdavStorageController;
      resetStorageController(mode: "webdav"): void;
      /** `false`: Zotero is offline, has no API key, or has a storage that it did not verify. */
      downloadFile(
        item: Zotero.Item,
        /** Zotero 9 to 11 read it in the same turn in which they begin the transfer. */
        requestCallbacks?: { readonly onStart?: StorageTransfer | undefined },
      ): Promise<StorageResult | false>;
      readonly syncInProgress: boolean;
    };
    Storage: {
      Local: {
        readonly SYNC_STATE_TO_DOWNLOAD: number;
        readonly SYNC_STATE_FORCE_DOWNLOAD: number;
        getEnabledForLibrary(libraryID: number): boolean;
        resetAllSyncStates(libraryID: number): Promise<void>;
      };
      Result: new () => StorageResult;
      Request: {
        readonly prototype: StorageRequest;
        /** Zotero 11: each running download by its `name`. It gives `null` when the download failed. */
        _runningDownloads?: Map<string, Promise<StorageResult | null>>;
      };
      /** The percentage from the first byte on, and `false` while no byte comes. */
      getItemDownloadProgress(item: Zotero.Item): number | false;
    };
  }

  interface StorageRequest {
    readonly type: "download" | "upload";
    /** The `libraryKey` of the item. */
    readonly name: string;
    _onStart?: StorageTransfer[];
    start(): Promise<StorageResult>;
  }

  type StorageTransfer = (request: StorageRequest) => Promise<StorageResult>;

  interface StorageResult {
    /** `true` when a file came or went, and `false` when the storage has no file. */
    localChanges: boolean;
    updateFromResults(results: readonly StorageResult[]): void;
  }

  interface WebdavStorageController {
    getPassword(): Promise<string>;
    checkServer(): Promise<void>;
    handleVerificationError(error: unknown, window: Window): Promise<boolean>;
    clearCachedCredentials(): void;
  }

  interface ZoteroSyncPane {
    storeLastStorageSettings(): void;
    updateStorageSettingsUI(): Promise<void>;
  }

  interface ZoteroOSKeyStore {
    encrypt(text: string): Promise<string>;
  }

  namespace _ZoteroTypes {
    namespace Reader {
      interface InternalReader<T extends keyof ViewTypeMap> {
        _updateState: (
          this: InternalReader<T>,
          state: Partial<InternalReader<T>["_state"]>,
          init?: boolean,
        ) => void;
      }
    }

    namespace MenuManager {
      interface LibraryMenuContext {
        collectionTreeRows?: Zotero.CollectionTreeRow[];
      }

      interface BaseMenuContext {
        setL10nArgs(l10nArgs: string): void;
      }
    }
  }

  interface nsIWindowMediator {
    getEnumerator(aWindowType: null): nsISimpleEnumerator;
    getMostRecentWindow(aWindowType: null): mozIDOMWindowProxy;
  }

  interface Window {
    readonly MozXULElement: {
      insertFTLIfNeeded(path: string): void;
    };
    readonly Zotero_Preferences?: { readonly Sync?: ZoteroSyncPane };
  }

  const Services: {
    logins: nsILoginManager;
    obs: nsIObserverService;
    prompt: {
      readonly BUTTON_POS_0: number;
      readonly BUTTON_POS_1: number;
      readonly BUTTON_TITLE_IS_STRING: number;
      /** The index of the button that the user pressed; 1 for a closed window. */
      confirmEx(
        parent: Window | null,
        title: string,
        text: string,
        flags: number,
        button0: string | null,
        button1: string | null,
        button2: string | null,
        checkLabel: string | null,
        checkValue: { value?: boolean },
      ): number;
    };
    dns: nsIDNSService;
    console: {
      logStringMessage(message: string): void;
    };
    wm: nsIWindowMediator;
    focus: nsIFocusManager;
    io: nsIIOService;
    scriptSecurityManager: nsIScriptSecurityManager;
    scriptloader: {
      loadSubScriptWithOptions(
        url: string,
        options: { target?: object; allowUnsafeURL?: boolean },
      ): void;
    };
  };
}

export {};
