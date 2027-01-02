// Zotero 9.0.3: chrome/content/zotero/xpcom/{recognizeDocument,progressQueue,attachments}.js and the submodule zotero/translate (src/translation/translate.js).
// Derived from Zotero sources; Copyright Corporation for Digital Scholarship, AGPL-3.0-or-later.
declare namespace _ZoteroTypes {
  interface ProgressRow {
    readonly id: number;
    readonly status: number;
    /** In the language of Zotero. */
    readonly message: string;
  }
  interface ProgressQueue {
    addListener(name: "rowupdated", listener: (row: ProgressRow) => void): void;
    removeListener(
      name: "rowupdated",
      listener: (row: ProgressRow) => void,
    ): void;
    getTotal(): number;
    deleteRow(itemID: number): void;
    /** Removes each row and each waiting item. */
    cancel(): void;
  }
}
declare namespace Zotero {
  const RecognizeDocument: {
    /** Ends with the whole queue, which can hold other items. A failure is a row of the queue. */
    recognizeItems(items: Item[]): Promise<void>;
    canUnrecognize(parent: Item): boolean;
    /** Erases a changed paper too. Ask `canUnrecognize` first. */
    unrecognize(parent: Item): Promise<void>;
  };
  const ProgressQueue: {
    readonly ROW_FAILED: number;
    readonly ROW_SUCCEEDED: number;
  };
  const ProgressQueues: { get(id: "recognize"): _ZoteroTypes.ProgressQueue };
  const Attachments: {
    shouldAutoRenameAttachment(attachment: Item): boolean;
    getFileBaseNameFromItem(
      parent: Item,
      options: { attachmentTitle: string },
    ): string;
    /** Empty when the attachment has no file. */
    getCorrectFileExtension(attachment: Item): string;
  };
  namespace Translate {
    interface Translator {
      readonly label: string;
    }
    class Search {
      setIdentifier(identifier: Record<string, string>): void;
      getTranslators(): Promise<Translator[]>;
      setTranslator(translators: Translator[]): void;
      setHandler(
        type: "select",
        handler: (
          translate: Search,
          found: Record<string, string>,
          choose: (chosen: Record<string, string>) => void,
        ) => void,
      ): void;
      /** Rejects when no translator gives an item. */
      translate(options: {
        libraryID: number;
        collections: number[];
        saveAttachments: boolean;
      }): Promise<Item[]>;
    }
  }
}
