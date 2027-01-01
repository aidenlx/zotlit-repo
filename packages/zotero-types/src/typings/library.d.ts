// Zotero 9.0.3: chrome/content/zotero/xpcom/data/{item,items,libraries,groups}.js and xpcom/collectionTreeRow.js.
// Derived from Zotero sources; Copyright Corporation for Digital Scholarship, AGPL-3.0-or-later.
declare namespace Zotero {
  interface Item {
    id: number;
    key: string;
    libraryID: number;
    /** `libraryID/key`. */
    libraryKey: string;
    parentItemID: number | false;
    topLevelItem: Item;
    isRegularItem(): boolean;
    isNote(): boolean;
    isAttachment(): boolean;
    isTopLevelItem(): boolean;
    isPDFAttachment(): boolean;
    getAttachments(): number[];
    getNotes(): number[];
    isStoredFileAttachment(): boolean;
    attachmentSyncState: number;
  }
  interface CollectionTreeRow {
    ref: { libraryID: number; key?: string };
    isCollection(): boolean;
    isGroup(): boolean;
    isLibrary(): boolean;
  }
  const Items: {
    get(id: number): Item | false;
    get(ids: number[]): Item[];
    getIDFromLibraryAndKey(libraryID: number, key: string): number | false;
    getByLibraryAndKeyAsync(
      libraryID: number,
      key: string,
    ): Promise<Item | false>;
  };
  const Libraries: {
    userLibraryID: number;
    get(
      id: number,
    ):
      | { libraryType: string; libraryID: number; libraryTypeID: number }
      | false;
  };
  const Groups: {
    getGroupIDFromLibraryID(id: number): number;
    getLibraryIDFromGroupID(groupID: number): number | false;
  };
  const DB: { queryAsync(sql: string): Promise<Record<string, unknown>[]> };
}
