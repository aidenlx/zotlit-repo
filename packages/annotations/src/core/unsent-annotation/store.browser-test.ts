import type { UnsentAnnotation } from "./model.ts";
import { openUnsentStore } from "./store.ts";

import { check } from "#__fixtures__/excerpt-image/check.ts";

const recordOf = (
  key: string,
  { userID = 1, comment = "first" } = {},
): UnsentAnnotation => ({
  key,
  userID,
  attachmentKey: "ATTACHMT",
  type: "highlight",
  server: "never-sent",
  wish: {
    kind: "save",
    changes: { comment: { seen: null, to: comment } },
    delivery: { kind: "ready" },
  },
  libraryVersion: 0,
});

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

async function recordCount(name: string): Promise<number> {
  const request = indexedDB.open(name);
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  request.onsuccess = () => {
    const database = request.result;
    const count = database
      .transaction("records")
      .objectStore("records")
      .count();
    count.onsuccess = () => {
      database.close();
      resolve(count.result);
    };
  };
  request.onerror = () =>
    reject(request.error ?? new Error("IndexedDB request failed"));
  return await promise;
}

export async function run(): Promise<string[]> {
  const passed: string[] = [];
  const mine = recordOf("AAAAAAAA", { comment: "second" });
  const other = recordOf("AAAAAAAA", { userID: 2 });
  {
    using store = await openUnsentStore("vault");
    await store.put(recordOf("AAAAAAAA"));
    await store.put(mine);
    await store.put(other);
    await store.put(recordOf("BBBBBBBB"));
    await store.remove(1, "BBBBBBBB");
  }
  {
    using store = await openUnsentStore("vault");
    using otherVault = await openUnsentStore("other-vault");
    check(
      JSON.stringify(await store.all()) === JSON.stringify([mine, other]) &&
        (await otherVault.all()).length === 0,
      "The records of a vault did not survive a new start",
    );
    passed.push("records survive a new start, for each user and vault");

    const broken = Object.assign(structuredClone(mine), { run: () => {} });
    check(
      (await rejects(() => store.put(broken))) &&
        JSON.stringify(await store.all()) === JSON.stringify([mine, other]),
      "A failed write was not reported, or it changed the record",
    );
    passed.push("a failed write rejects and keeps the record");
  }
  const name = "vault-zotlit-unsent-annotations";
  await raiseVersion(name);
  check(
    (await rejects(() => openUnsentStore("vault"))) &&
      (await recordCount(name)) === 2,
    "The store of a later version did not stay as it is",
  );
  passed.push("the store of a later version stays as it is");
  return passed;
}
