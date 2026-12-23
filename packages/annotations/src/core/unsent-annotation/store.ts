import type { DBSchema } from "idb";
import { openDB } from "idb";

import type { UnsentAnnotation } from "./model.ts";

const SCHEMA_VERSION = 1;

interface UnsentSchema extends DBSchema {
  records: {
    key: [userID: number, key: string];
    value: UnsentAnnotation;
  };
}

export interface UnsentStore extends Disposable {
  all(): Promise<readonly UnsentAnnotation[]>;
  /** Resolves when the record is on the disk. */
  put(record: UnsentAnnotation): Promise<void>;
  remove(userID: number, key: string): Promise<void>;
}

/**
 * The records are the only copy of the user's work. So a later schema version
 * converts them in `upgrade`, and a store of a later ZotLit fails to open.
 */
export async function openUnsentStore(appId: string): Promise<UnsentStore> {
  const db = await openDB<UnsentSchema>(
    `${appId}-zotlit-unsent-annotations`,
    SCHEMA_VERSION,
    {
      upgrade(database) {
        database.createObjectStore("records", { keyPath: ["userID", "key"] });
      },
      blocking() {
        db.close();
      },
    },
  );
  const write = () =>
    db.transaction("records", "readwrite", { durability: "strict" });
  return {
    all: () => db.getAll("records"),
    async put(record) {
      const tx = write();
      await Promise.all([tx.store.put(record), tx.done]);
    },
    async remove(userID, key) {
      const tx = write();
      await Promise.all([tx.store.delete([userID, key]), tx.done]);
    },
    [Symbol.dispose]() {
      db.close();
    },
  };
}
