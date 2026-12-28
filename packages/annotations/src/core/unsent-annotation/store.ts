import type { DBSchema } from "idb";
import { openDB } from "idb";

import type { Target, UnsentAnnotation } from "./model.ts";

const SCHEMA_VERSION = 1;

/** On the disk, the slot `userID` holds the target of a record. */
type StoredRecord = Omit<UnsentAnnotation, "target"> & {
  readonly userID: Target;
};

interface UnsentSchema extends DBSchema {
  records: {
    key: [userID: Target, key: string];
    value: StoredRecord;
  };
}

export interface UnsentStore extends Disposable {
  all(): Promise<readonly UnsentAnnotation[]>;
  put(...records: UnsentAnnotation[]): Promise<void>;
  remove(target: Target, key: string): Promise<void>;
}

const toStored = ({ target, ...rest }: UnsentAnnotation): StoredRecord => ({
  userID: target,
  ...rest,
});

const fromStored = ({ userID, ...rest }: StoredRecord): UnsentAnnotation => ({
  target: userID,
  ...rest,
});

/**
 * The records are the only copy of the user's work. So a later schema version
 * converts them in `upgrade`, and a store of a later ZotLit fails to open.
 */
export async function openUnsentStore(appId: string): Promise<UnsentStore> {
  const db = await openDB<UnsentSchema>(
    `${appId}-zotlit-unsent`,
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
    all: async () => (await db.getAll("records")).map(fromStored),
    async put(...records) {
      const tx = write();
      await Promise.all([
        ...records.map((record) => tx.store.put(toStored(record))),
        tx.done,
      ]);
    },
    async remove(target, key) {
      const tx = write();
      await Promise.all([tx.store.delete([target, key]), tx.done]);
    },
    [Symbol.dispose]() {
      db.close();
    },
  };
}
