import type { CitationIndexHarness } from "#__fixtures__/citation-index/test-harness.ts";
import type {
  CitationParseClient,
  ParseWorkerState,
} from "#core/citation-parse/client.ts";
import { Effect, SubscriptionRef } from "effect";
import { expect, it, vi } from "vitest";

import { ParsedNote } from "./parsed-note.ts";

import {
  createCitationIndexHarness,
  MemoryStore,
} from "#__fixtures__/citation-index/test-harness.ts";
import { ParseWorkerDied } from "#core/citation-parse/client.ts";
import { scanForRendering } from "#worker/citation-index/scan-note.ts";

const settle = (harness: CitationIndexHarness) =>
  harness.index.bridge.runPromise(harness.index.waitUntilSettled(1000));

const keysOf = (harness: CitationIndexHarness) =>
  harness.index.bridge.runSync(harness.index.citationKeys());

async function indexed(
  options: Parameters<typeof createCitationIndexHarness>[1],
) {
  const harness = await createCitationIndexHarness(
    { "draft.md": "@doe2024" },
    { notes: false, ...options },
  );
  harness.workspace.layoutReady();
  await harness.index.bridge.runPromise(harness.index.whenIndexed);
  expect(keysOf(harness)).toEqual(["doe2024"]);
  return harness;
}

it("resolves an editor replacement but keeps the saved keys until the file changes", async () => {
  await using harness = await indexed({});
  const { index, draft } = harness;
  const source = "See [@roe2025].";
  const preview = await index.bridge.runPromise(
    index.previewDocument(
      draft,
      new ParsedNote(source, scanForRendering(source)),
    ),
  );
  expect(preview.set.occurrences.map(({ raw }) => raw)).toEqual(["roe2025"]);
  expect(keysOf(harness)).toEqual(["doe2024"]);
  const saved = await index.bridge.runPromise(index.getCitationDocument(draft));
  expect(saved.source).toBe("@doe2024");
  expect(saved.set.occurrences.map(({ raw }) => raw)).toEqual(["doe2024"]);
  harness.metadataCache.change(draft, source);
  await settle(harness);
  expect(keysOf(harness)).toEqual(["roe2025"]);
});

function failingStore(store: MemoryStore) {
  const fail = { get: false, put: (_text: string) => false };
  return {
    fail,
    openStore: () =>
      Promise.resolve({
        load: () => store.load(),
        get: (path: string) =>
          fail.get
            ? Promise.reject(new Error("Store read failed"))
            : store.get(path),
        getMany: (paths: readonly string[]) => store.getMany(paths),
        put: (record: Parameters<MemoryStore["put"]>[0]) =>
          fail.put(record.citekeys.map(({ raw }) => raw).join(" "))
            ? Promise.reject(new Error("Store write failed"))
            : store.put(record),
        drop: (path: string) => store.drop(path),
        clear: () => store.clear(),
        close() {},
      }),
  };
}

function losingClient() {
  const lose = { text: "" };
  const live: ParseWorkerState = { state: "live" };
  const worker = Effect.runSync(SubscriptionRef.make(live));
  return {
    lose,
    restart: () => Effect.runSync(SubscriptionRef.set(worker, live)),
    wrapClient: (client: CitationParseClient): CitationParseClient => ({
      ...client,
      states: SubscriptionRef.changes(worker),
      index: (appId, request) =>
        client.index(appId, request).pipe(
          Effect.filterOrFail(
            () => request.text !== lose.text,
            () => ParseWorkerDied.make({ message: "Reply lost after commit" }),
          ),
        ),
    }),
  };
}

it("replaces the keys of a note when the Worker could not read its stored record", async () => {
  const store = new MemoryStore();
  const { fail, openStore } = failingStore(store);
  await using harness = await indexed({ store, openStore });
  fail.get = true;
  harness.metadataCache.change(harness.draft, "@roe2025");
  await settle(harness);
  expect(keysOf(harness)).toEqual(["roe2025"]);
});

it("replaces the keys of a note when the answer of a committed edit was lost", async () => {
  const { lose, wrapClient } = losingClient();
  await using harness = await indexed({ wrapClient });
  lose.text = "@roe2025";
  harness.metadataCache.change(harness.draft, "@roe2025");
  await settle(harness);
  expect(keysOf(harness)).toEqual(["doe2024"]);
  lose.text = "";
  harness.metadataCache.change(harness.draft, "@roe2025");
  await settle(harness);
  expect(keysOf(harness)).toEqual(["roe2025"]);
});

it("restores the keys again after the Worker restarts", async () => {
  const { lose, restart, wrapClient } = losingClient();
  await using harness = await indexed({ wrapClient });
  lose.text = "@roe2025";
  harness.metadataCache.change(harness.draft, "@roe2025");
  await settle(harness);
  expect(keysOf(harness)).toEqual(["doe2024"]);
  restart();
  await vi.waitFor(() => expect(keysOf(harness)).toEqual(["roe2025"]));
});

it("keeps the same keys as a restore after fast edits of one note", async () => {
  const store = new MemoryStore();
  await using harness = await indexed({ store });
  harness.metadataCache.change(harness.draft, "@roe2025 @doe2024");
  harness.metadataCache.change(harness.draft, "@smith2021");
  harness.metadataCache.change(harness.draft, "@smith2021 @roe2025");
  await settle(harness);
  const live = {
    citekeys: keysOf(harness),
    byPath: [
      ...harness.index.bridge.runSync(
        harness.index.citationsByPath(["citekey", "wikilink", "annotation"]),
      ),
    ],
  };
  await using restored = await createCitationIndexHarness(
    { "draft.md": "@smith2021 @roe2025" },
    { notes: false, store },
  );
  expect(live).toEqual({
    citekeys: keysOf(restored),
    byPath: [
      ...restored.index.bridge.runSync(
        restored.index.citationsByPath(["citekey", "wikilink", "annotation"]),
      ),
    ],
  });
  expect(new Set(live.citekeys)).toEqual(new Set(["smith2021", "roe2025"]));
});
