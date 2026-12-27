import { Equal } from "effect";

import { opened } from "./gestures.ts";
import type { UnsentAnnotation } from "./model.ts";
import { openUnsentStore } from "./store.ts";

import { check } from "#__fixtures__/excerpt-image/check.ts";

const recordOf = (
  key: string,
  {
    target = 1,
    comment = "first",
  }: { readonly target?: number | string; readonly comment?: string } = {},
): UnsentAnnotation =>
  opened(
    // @ts-expect-error A record does not name its target yet.
    { key, target, attachmentKey: "ATTACHMT", type: "highlight" },
    { version: 1, fields: { comment }, trashed: false },
  );

const rejects = async (run: () => Promise<unknown>) => {
  try {
    await run();
    return false;
  } catch {
    return true;
  }
};

async function raiseVersion(name: string): Promise<void> {
  const request = indexedDB.open(name, 2);
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  request.onsuccess = () => {
    request.result.close();
    resolve();
  };
  request.onerror = () =>
    reject(request.error ?? new Error("IndexedDB request failed"));
  await promise;
}

interface RawRecord {
  readonly userID?: unknown;
}

async function onDisk(name: string): Promise<RawRecord[]> {
  const request = indexedDB.open(name);
  const { promise, resolve, reject } = Promise.withResolvers<RawRecord[]>();
  request.onsuccess = () => {
    const database = request.result;
    const records = database
      .transaction("records")
      .objectStore("records")
      .getAll();
    records.onsuccess = () => {
      database.close();
      resolve(records.result);
    };
  };
  request.onerror = () =>
    reject(request.error ?? new Error("IndexedDB request failed"));
  return await promise;
}

export async function run(): Promise<string[]> {
  const passed: string[] = [];
  const mine = recordOf("AAAAAAAA", { comment: "second" });
  const other = recordOf("AAAAAAAA", { target: 2 });
  const local = recordOf("AAAAAAAA", { target: "XmplSrv00Id1" });
  {
    using store = await openUnsentStore("vault");
    await store.put(recordOf("AAAAAAAA"));
    await store.put(mine);
    await store.put(other);
    await store.put(local);
    await store.put(recordOf("BBBBBBBB"));
    await store.remove(1, "BBBBBBBB");
  }
  {
    using store = await openUnsentStore("vault");
    using otherVault = await openUnsentStore("other-vault");
    check(
      Equal.equals(await store.all(), [mine, other, local]) &&
        (await otherVault.all()).length === 0,
      "The records of a vault did not survive a new start",
    );
    passed.push("records survive a new start, for each target and vault");

    const broken = Object.assign(structuredClone(mine), { run: () => {} });
    check(
      (await rejects(() => store.put(broken))) &&
        Equal.equals(await store.all(), [mine, other, local]),
      "A failed write was not reported, or it changed the record",
    );
    passed.push("a failed write rejects and keeps the record");

    // @ts-expect-error The store does not take a local target yet.
    await store.remove("XmplSrv00Id1", "AAAAAAAA");
  }
  {
    using store = await openUnsentStore("vault");
    check(
      Equal.equals(await store.all(), [mine, other]),
      "The removal of a record changed the records of another target",
    );
    passed.push("a removal keeps the records of the other targets");
  }
  const name = "vault-zotlit-unsent";
  const [first] = await onDisk(name);
  check(
    first?.userID === 1 && !("target" in first),
    "The target of a record is not in the slot userID on the disk",
  );
  passed.push("the slot userID holds the target on the disk");
  await raiseVersion(name);
  check(
    (await rejects(() => openUnsentStore("vault"))) &&
      (await onDisk(name)).length === 2,
    "The store of a later version did not stay as it is",
  );
  passed.push("the store of a later version stays as it is");
  return passed;
}
