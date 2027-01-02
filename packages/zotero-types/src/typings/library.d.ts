// Zotero 9.0.3: chrome/content/zotero/xpcom/data/{item,items,libraries,groups}.js and xpcom/collectionTreeRow.js.
// Derived from Zotero sources; Copyright Corporation for Digital Scholarship, AGPL-3.0-or-later.
declare namespace Zotero {
  type CreatorJSON = { creatorType: string } & (
    | { firstName: string; lastName: string }
    | { name: string }
  );
  class Item {
    constructor(itemType: string);
    id: number;
    key: string;
    libraryID: number;
    /** `libraryID/key`. */
    libraryKey: string;
    readonly itemType: string;
    parentItemID: number | false;
    readonly parentItem: Item | undefined;
    /** SQL, in UTC. */
    readonly dateModified: string;
    topLevelItem: Item;
    isRegularItem(): boolean;
    isNote(): boolean;
    isAttachment(): boolean;
    isTopLevelItem(): boolean;
    isPDFAttachment(): boolean;
    isEPUBAttachment(): boolean;
    isEditable(): boolean;
    getAttachments(): number[];
    numAttachments(includeTrashed: boolean): number;
    getNotes(): number[];
    isStoredFileAttachment(): boolean;
    attachmentSyncState: number;
    readonly attachmentFilename: string;
    getField(
      field: string,
      unformatted?: boolean,
      includeBaseMapped?: boolean,
    ): string;
    setField(field: string, value: string): void;
    getCreatorsJSON(): CreatorJSON[];
    getCollections(): number[];
    setCollections(collectionIDs: number[]): void;
    /** In a transaction. */
    save(): Promise<unknown>;
    saveTx(): Promise<unknown>;
    /** In a transaction. */
    erase(): Promise<unknown>;
    /** `true` when the file has the new name, `false` without a file, or a negative error code. */
    renameAttachmentFile(
      newName: string,
      options: { overwrite: boolean; unique: boolean },
    ): Promise<boolean | number>;
    setAutoAttachmentTitle(): void;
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
  const DB: {
    queryAsync(sql: string): Promise<Record<string, unknown>[]>;
    executeTransaction<A>(run: () => Promise<A>): Promise<A>;
  };
}
