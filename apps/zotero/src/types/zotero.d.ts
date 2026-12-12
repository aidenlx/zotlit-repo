declare global {
  const __DEV__: boolean;
  const __CLOUD_LINE__: "production" | "beta" | "development" | null;

  namespace Zotero {
    namespace Profile {
      const dir: string;
    }
    const OSKeyStore: ZoteroOSKeyStore | undefined;
  }

  // zotero-types gives Zotero.Sync the type any.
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

  // The Sync pane of Zotero's settings window, once it has loaded.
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
      loadSubScript(url: string, targetObj?: object, charset?: string): void;
    };
  };
}

export {};
