import type { CitationParseClient } from "#core/citation-parse/client.ts";
import "fake-indexeddb/auto";
import { SecureRandom } from "effect/crypto";
import { openDB, deleteDB } from "idb";
import { expect, it } from "vitest";

import { CitationIndex } from "./service.ts";

import {
  createCitationIndexHarness,
  makeFile,
} from "#__fixtures__/citation-index/test-harness.ts";
import { openCitekeyStore } from "#worker/citation-index/store.ts";

it("discards schema v1 once, then restores current records without a read", async () => {
  const appId = SecureRandom.uuidV4Unsafe();
  const name = `${appId}-zotlit-citation-index`;
  const body = "@doe2024";
  const legacy = await openDB(name, 1, {
    upgrade(db) {
      db.createObjectStore("scans", { keyPath: "path" });
    },
  });
  await legacy.put("scans", {
    path: "draft.md",
    ...makeFile("draft.md", body).stat,
    occurrences: [
      {
        kind: "citekey",
        raw: "old-key",
        position: {
          start: { line: 0, col: 0, offset: 0 },
          end: { line: 0, col: 8, offset: 8 },
        },
      },
    ],
  });
  legacy.close();
  const options = {
    notes: false,
    openStore: () => openCitekeyStore(appId),
  };
  try {
    {
      await using harness = await createCitationIndexHarness(
        { "draft.md": body },
        options,
      );
      expect(
        harness.index.bridge.runSync(harness.index.citationKeys()),
      ).toEqual([]);
      harness.workspace.layoutReady();
      await harness.index.bridge.runPromise(harness.index.whenIndexed);
      expect(
        harness.index.bridge.runSync(harness.index.citationKeys()),
      ).toEqual(["doe2024"]);
    }
    {
      await using restored = await createCitationIndexHarness(
        { "draft.md": body },
        options,
      );
      expect(
        restored.index.bridge.runSync(restored.index.citationKeys()),
      ).toEqual(["doe2024"]);
      restored.workspace.layoutReady();
      await restored.index.bridge.runPromise(restored.index.whenIndexed);
      expect(restored.vault.reads).toEqual([]);
      await restored.runtime.runPromise(
        CitationIndex.use((index) => index.reset),
      );
      await restored.index.bridge.runPromise(restored.index.whenIndexed);
      expect(restored.vault.reads).toEqual(["draft.md"]);
    }
  } finally {
    await deleteDB(name);
  }
});

it("restores the index after a restart from the same database without an Index request", async () => {
  const appId = SecureRandom.uuidV4Unsafe();
  const puts: string[] = [];
  let indexRequests = 0;
  const options = {
    notes: false,
    openStore: async () => {
      const store = await openCitekeyStore(appId);
      return {
        ...store,
        put: (record: Parameters<typeof store.put>[0]) => {
          puts.push(record.path);
          return store.put(record);
        },
      };
    },
    wrapClient: (client: CitationParseClient): CitationParseClient => ({
      ...client,
      index: (id, request) => {
        indexRequests++;
        return client.index(id, request);
      },
    }),
  };
  const documents = { "draft.md": "@doe2024 [[Doe 2024]]" };
  try {
    {
      await using harness = await createCitationIndexHarness(
        documents,
        options,
      );
      harness.workspace.layoutReady();
      await harness.index.bridge.runPromise(harness.index.whenIndexed);
      expect(puts).toEqual(["draft.md"]);
    }
    indexRequests = 0;
    await using restored = await createCitationIndexHarness(documents, options);
    restored.workspace.layoutReady();
    await restored.index.bridge.runPromise(restored.index.whenIndexed);
    expect(
      restored.index.bridge.runSync(restored.index.citationKeys()),
    ).toEqual(["doe2024"]);
    expect(indexRequests).toBe(0);
    expect(restored.vault.reads).toEqual([]);
  } finally {
    await deleteDB(`${appId}-zotlit-citation-index`);
  }
});

it("discards schema v2 once, then scans each note once", async () => {
  const appId = SecureRandom.uuidV4Unsafe();
  const name = `${appId}-zotlit-citation-index`;
  const body = "[@doe2024]";
  const legacy = await openDB(name, 2, {
    upgrade(db) {
      db.createObjectStore("scans", { keyPath: "path" });
    },
  });
  await legacy.put("scans", {
    path: "draft.md",
    ...makeFile("draft.md", body).stat,
    scannerRevision: 1,
    citekeys: [],
    wikilinks: [],
    malformedWikilinks: [],
    annotations: [],
    malformedAnnotationCitations: [],
  });
  legacy.close();
  const options = { notes: false, openStore: () => openCitekeyStore(appId) };
  try {
    {
      await using harness = await createCitationIndexHarness(
        { "draft.md": body },
        options,
      );
      harness.workspace.layoutReady();
      await harness.index.bridge.runPromise(harness.index.whenIndexed);
      expect(harness.vault.reads).toEqual(["draft.md"]);
      expect(
        harness.index.bridge.runSync(harness.index.citationKeys()),
      ).toEqual(["doe2024"]);
    }
    await using restored = await createCitationIndexHarness(
      { "draft.md": body },
      options,
    );
    restored.workspace.layoutReady();
    await restored.index.bridge.runPromise(restored.index.whenIndexed);
    expect(restored.vault.reads).toEqual([]);
  } finally {
    await deleteDB(name);
  }
});
