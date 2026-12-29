// Zotero 9.0.3 Firefox 140 ESR platform surface used by the Companion.
// Derived from Zotero chrome/content/zotero/xpcom and Mozilla XPIDL interfaces.
// Credit: Corporation for Digital Scholarship (AGPL-3.0-or-later), Mozilla contributors (MPL-2.0).
interface nsILoginInfo {
  username: string;
}
interface nsILoginManager {
  searchLoginsAsync(query: {
    origin: string;
    httpRealm: string;
  }): Promise<nsILoginInfo[]>;
  /** Firefox 140 (Zotero 9 and 10) only. */
  removeLogin?(login: nsILoginInfo): void;
  /** Firefox 153 (Zotero 11) only. */
  removeLoginAsync?(login: nsILoginInfo): Promise<void>;
  addLoginAsync(login: nsILoginInfo): Promise<nsILoginInfo>;
}
interface nsIObserverService {
  addObserver(
    observer: { observe(subject: unknown, topic: string, data: string): void },
    topic: string,
  ): void;
  removeObserver(observer: object, topic: string): void;
}
interface nsIDNSService {
  myHostName: string;
}
interface nsIDocShell {
  domWindow: object;
}
interface nsIAppWindow {
  docShell: nsIDocShell;
}
interface nsIWindowMediatorListener {
  onOpenWindow(window: nsIAppWindow): void;
  onCloseWindow(window: nsIAppWindow): void;
}
type nsISimpleEnumerator = Iterable<Window>;
type mozIDOMWindowProxy = object;
interface nsIWindowMediator {
  getEnumerator(type: string | null): nsISimpleEnumerator;
  getMostRecentWindow(type: string | null): Window | null;
  addListener(listener: nsIWindowMediatorListener): void;
  removeListener(listener: nsIWindowMediatorListener): void;
}
interface nsIFocusManager {
  activeWindow: Window | null;
}
interface nsIURI {
  spec: string;
}
interface nsIIOService {
  newURI(url: string): nsIURI;
}
interface nsIScriptSecurityManager {
  getSystemPrincipal(): object;
}
declare const Ci: {
  nsILoginInfo: object;
  nsIExternalProtocolService: object;
  amIAddonManagerStartup: object;
};
declare const Cc: Record<
  string,
  {
    getService(id: object): {
      loadURI(uri: nsIURI, principal: object): void;
      registerChrome(
        manifest: nsIURI,
        entries: readonly (readonly string[])[],
      ): { destruct(): void };
    };
  }
>;
declare const Components: {
  results: { NS_ERROR_ILLEGAL_VALUE: number };
  utils: {
    importGlobalProperties(
      names: readonly ("AbortController" | "FormData")[],
    ): void;
  };
  Constructor(
    contract: string,
    id: object,
    init: string,
  ): new (
    origin: string,
    formAction: null,
    realm: string,
    username: string,
    password: string,
    userField: string,
    passwordField: string,
  ) => nsILoginInfo;
};
declare const PathUtils: { join(...paths: string[]): string };
declare class Localization {
  constructor(files: string[]);
  formatValue(
    id: string,
    args?: Record<string, string | number>,
  ): Promise<string | null>;
}

interface Document {
  createXULElement(name: string): XULElement;
  l10n: {
    translateFragment(element: Element): Promise<void>;
    setAttributes(
      element: Element,
      id: string,
      args?: Record<string, string | number>,
    ): void;
  };
}

interface XULElement extends HTMLElement {
  open: boolean;
}
