import "fake-indexeddb/auto";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import { deleteDB, openDB } from "idb";
import { expect } from "vitest";

import type { IndexRequest } from "./index-store.ts";
import { makeIndexStore } from "./index-store.ts";
import {
  deleteCitekeyStore,
  openRebuiltCitekeyStore,
} from "./rebuilt-store.ts";
import { scanNote } from "./scan-note.ts";
import { openCitekeyStore, SCANNER_REVISION } from "./store.ts";

const writeNewerStore = async (name: string) => {
  const newer = await openDB(name, 99, {
    upgrade(db) {
      db.createObjectStore("future", { keyPath: "id" });
    },
  });
  newer.close();
};

it("deletes and rebuilds a store that a newer version wrote", async () => {
  const appId = SecureRandom.uuidV4Unsafe();
  const name = `${appId}-zotlit-citation-index`;
  await writeNewerStore(name);
  try {
    const store = await openRebuiltCitekeyStore(appId);
    using _close = { [Symbol.dispose]: () => store.close() };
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

it.effect(
  "Reset deletes a store whose open fails, so the next open succeeds",
  () => {
    const appId = SecureRandom.uuidV4Unsafe();
    const name = `${appId}-zotlit-citation-index`;
    return Effect.gen(function* () {
      yield* Effect.promise(() => writeNewerStore(name));
      const index = yield* makeIndexStore(
        () => openCitekeyStore(appId),
        (request: IndexRequest) => Effect.sync(() => scanNote(request.text)),
        () => deleteCitekeyStore(appId),
      );
      const failure = yield* Effect.flip(index.records(["draft.md"]));
      expect(failure.message).toContain("VersionError");

      yield* index.clear;
      yield* index.index({
        path: "draft.md",
        mtime: 1,
        size: 1,
        generation: 1,
        text: "@doe2024",
      });

      expect(
        (yield* index.records(["draft.md"])).map(({ path }) => path),
      ).toEqual(["draft.md"]);
      const databases = yield* Effect.promise(() => indexedDB.databases());
      expect(databases.find((db) => db.name === name)?.version).toBeLessThan(
        99,
      );
    }).pipe(
      Effect.scoped,
      Effect.ensuring(Effect.promise(() => deleteDB(name))),
    );
  },
);
