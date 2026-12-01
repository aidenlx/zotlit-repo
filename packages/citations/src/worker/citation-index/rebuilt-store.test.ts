import "fake-indexeddb/auto";
import { SecureRandom } from "effect/crypto";
import { deleteDB, openDB } from "idb";
import { expect, it } from "vitest";

import { openRebuiltCitekeyStore } from "./rebuilt-store.ts";
import { SCANNER_REVISION } from "./store.ts";

it("deletes and rebuilds a store that a newer version wrote", async () => {
  const appId = SecureRandom.uuidV4Unsafe();
  const name = `${appId}-zotlit-citation-index`;
  const newer = await openDB(name, 99, {
    upgrade(db) {
      db.createObjectStore("future", { keyPath: "id" });
    },
  });
  newer.close();
  try {
    using store = await openRebuiltCitekeyStore(appId);
    await store.put({
      path: "draft.md",
      mtime: 1,
      size: 1,
      scannerRevision: SCANNER_REVISION,
      citekeys: [],
      wikilinks: [],
      malformedWikilinks: [],
      annotations: [],
      malformedAnnotationCitations: [],
      citations: [],
      citationDigest: "",
    });

    expect((await store.get("draft.md"))?.path).toBe("draft.md");
    expect(store.rebuilt).toBe(true);
  } finally {
    await deleteDB(name);
  }
});
