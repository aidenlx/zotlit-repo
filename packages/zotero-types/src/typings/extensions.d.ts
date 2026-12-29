// Zotero host extensions derived from Zotero 9.0.3 and Zotero 10 sources.
// Sources: xpcom/sync/syncRunner.js, xpcom/storage/{storageLocal,webdav}.js,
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
    };
    Storage: {
      Local: { resetAllSyncStates(libraryID: number): Promise<void> };
    };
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
      confirm(parent: Window | null, title: string, text: string): boolean;
      readonly BUTTON_POS_0: number;
      readonly BUTTON_POS_1: number;
      readonly BUTTON_TITLE_IS_STRING: number;
      /** Gives the position of the button that the user selected. */
      confirmEx(
        parent: Window | null,
        title: string,
        text: string,
        flags: number,
        button0: string,
        button1: string,
        button2: null,
        checkLabel: null,
        checkState: object,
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
