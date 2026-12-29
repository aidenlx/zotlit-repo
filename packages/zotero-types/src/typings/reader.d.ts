// Zotero 9.0.3: chrome/content/zotero/xpcom/reader.js and reader/src/common/reader.js.
// Derived from Zotero sources; Copyright Corporation for Digital Scholarship, AGPL-3.0-or-later.
declare namespace _ZoteroTypes {
  interface MainWindow extends Window {
    Zotero_Tabs: { selectedID: string };
    ZoteroPane?: {
      /** Zotero 11: `xpcom/zoteroPane.js`. */
      libraryViews?: Iterable<LibraryView>;
    };
  }
  /** Zotero 11: `elements/libraryView.js`. */
  interface LibraryView extends Element {
    /** True from just before `onLibraryViewLoad`. */
    loaded: boolean;
    getElement(id: string): Element | null;
  }
  type CollectionTree = Zotero.CollectionTreeRow;
  interface ReaderInstance {
    itemID?: number;
    _initPromise: Promise<void>;
    _internalReader: Reader.InternalReader<"pdf">;
  }
  namespace Reader {
    interface ViewTypeMap {
      pdf: unknown;
    }
    interface InternalReader<T extends keyof ViewTypeMap> {
      _state: { selectedAnnotationIDs: string[] };
    }
    type EventParams<
      T extends "createViewContextMenu" | "createAnnotationContextMenu",
    > = {
      reader: ReaderInstance;
      params: T extends "createAnnotationContextMenu"
        ? { ids: string[]; currentID?: string }
        : unknown;
      append(this: void, menu: { label: string; onCommand(): void }): void;
    };
  }
  namespace Notifier {
    type Type =
      | "item"
      | "item-tag"
      | "tag"
      | "collection"
      | "collection-item"
      | "trash"
      | "group"
      | "tab"
      | "sync";
    type Event = string;
    type Notify = (
      ...args: [
        event: Event,
        type: Type,
        ids: (number | string)[],
        extraData: Record<string, unknown>,
      ]
    ) => void | Promise<void>;
  }
}
declare namespace Zotero {
  const Reader: {
    _readers: _ZoteroTypes.ReaderInstance[];
    getByTabID(id: string): _ZoteroTypes.ReaderInstance | undefined;
    registerEventListener<
      T extends "createViewContextMenu" | "createAnnotationContextMenu",
    >(
      name: T,
      handler: (event: _ZoteroTypes.Reader.EventParams<T>) => void,
      pluginID: string,
    ): void;
    unregisterEventListener<
      T extends "createViewContextMenu" | "createAnnotationContextMenu",
    >(
      name: T,
      handler: (event: _ZoteroTypes.Reader.EventParams<T>) => void,
    ): void;
  };
  const Notifier: {
    registerObserver(
      observer: { notify: _ZoteroTypes.Notifier.Notify },
      types: _ZoteroTypes.Notifier.Type[],
      id: string,
    ): string;
    unregisterObserver(id: string): void;
  };
}
