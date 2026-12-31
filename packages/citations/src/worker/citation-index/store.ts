import type { DBSchema } from "idb";
import { openDB } from "idb";

import type { NoteScanRecord } from "./scan-note.ts";

export const SCANNER_REVISION = 2;

export interface FileScan extends Pick<
  NoteScanRecord,
  | "citekeys"
  | "wikilinks"
  | "malformedWikilinks"
  | "annotations"
  | "malformedAnnotationCitations"
> {
  mtime: number;
  size: number;
  scannerRevision: number;
}

export interface CitekeyRecord extends FileScan {
  path: string;
}

export interface StoredRecord
  extends CitekeyRecord, Pick<NoteScanRecord, "citations" | "escapes"> {
  citationDigest: string;
}

export interface AnchoredRecord extends CitekeyRecord {
  anchors: string;
}

export interface CitationDocumentRecord
  extends AnchoredRecord, Pick<NoteScanRecord, "citations" | "escapes"> {}

export interface CitekeyStore {
  readonly rebuilt?: boolean;
  load(): Promise<StoredRecord[]>;
  get(path: string): Promise<StoredRecord | undefined>;
  getMany(paths: readonly string[]): Promise<StoredRecord[]>;
  put(record: StoredRecord): Promise<void>;
  drop(path: string): Promise<void>;
  clear(): Promise<void>;
  close(): void;
}

const SCANS = "scans";

const SCHEMA_VERSION = 3;

interface CitationIndexSchema extends DBSchema {
  scans: { key: string; value: StoredRecord };
}

export const citekeyStoreName = (appId: string) =>
  `${appId}-zotlit-citation-index`;

export async function openCitekeyStore(appId: string): Promise<CitekeyStore> {
  const db = await openDB<CitationIndexSchema>(
    citekeyStoreName(appId),
    SCHEMA_VERSION,
    {
      upgrade(database) {
        if (database.objectStoreNames.contains(SCANS)) {
          database.deleteObjectStore(SCANS);
        }
        database.createObjectStore(SCANS, { keyPath: "path" });
      },
    },
  );
  return {
    load: () => db.getAll(SCANS),
    get: (path) => db.get(SCANS, path),
    getMany: async (paths) => {
      const transaction = db.transaction(SCANS);
      const records = await Promise.all(
        paths.map((path) => transaction.store.get(path)),
      );
      await transaction.done;
      return records.filter((record) => record !== undefined);
    },
    put: async (record) => {
      await db.put(SCANS, record);
    },
    drop: (path) => db.delete(SCANS, path),
    clear: () => db.clear(SCANS),
    close: () => db.close(),
  };
}
