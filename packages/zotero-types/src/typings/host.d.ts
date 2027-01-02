// Zotero 9.0.3: chrome/content/zotero/xpcom/{zotero,prefs,file,http,progressWindow,utilities_internal}.js, xpcom/server/server.js.
// Derived from Zotero sources; Copyright Corporation for Digital Scholarship, AGPL-3.0-or-later.
declare namespace _ZoteroTypes {
  interface HTTP {
    request(
      method: string,
      url: string | nsIURI,
      options?: {
        body?: unknown;
        headers?: Record<string, string | undefined>;
        responseType?: string;
        errorDelayIntervals?: number[];
        errorDelayMax?: number;
        anon?: boolean;
        requestObserver?(this: void, xhr: XMLHttpRequest): void;
      },
    ): Promise<XMLHttpRequest>;
  }

  interface ServerEndpoint {
    readonly supportedMethods?: readonly string[];
    readonly supportedDataTypes?: readonly string[];
    /** Zotero passes this object only to an `init` with one parameter. */
    init(request: {
      readonly headers: Readonly<Record<string, string | undefined>>;
      readonly data: unknown;
    }): Promise<number | [status: number, contentType: string, body: string]>;
  }
}
declare namespace Zotero {
  const Sync: ZoteroSync;
  const HTTP: _ZoteroTypes.HTTP;
  const Server: {
    readonly Endpoints: Record<string, new () => _ZoteroTypes.ServerEndpoint>;
  };
  const locale: string;
  function debug(message: string, level?: number): void;
  function launchURL(url: string): void;
  function alert(window: Window | null, title: string, message: string): void;
  function getMainWindow(): _ZoteroTypes.MainWindow | null;
  function getMainWindows(): _ZoteroTypes.MainWindow[];
  const DataDirectory: { dir: string };
  const File: {
    pathToFileURI(path: string): string;
    putContentsAsync(path: string, content: string): Promise<number>;
    removeIfExists(path: string): Promise<boolean>;
  };
  const Utilities: {
    Internal: { copyTextToClipboard(text: string): void };
    /** The DOIs of the text, or its ISBNs, or its arXiv, ADS or PubMed ids. */
    extractIdentifiers(text: string): Record<string, string>[];
  };
  function getString(name: string): string;
  const Prefs: {
    get(key: string, global?: boolean): unknown;
    set(key: string, value: string | number | boolean, global?: boolean): void;
    registerObserver(
      key: string,
      callback: () => void,
      global?: boolean,
    ): symbol;
    unregisterObserver(id: symbol): void;
  };
  const PreferencePanes: {
    register(options: {
      pluginID: string;
      src: string;
      label?: string;
      scripts?: string[];
      stylesheets?: string[];
    }): Promise<string>;
    unregister(id: string): void;
  };
  class ProgressWindow {
    constructor(options: { window: Window | null; closeOnClick?: boolean });
    changeHeadline(text: string): void;
    addDescription(text: string): void;
    show(): boolean;
    startCloseTimer(ms: number): void;
    close(): void;
  }
}
