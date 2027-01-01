import type {
  CitationIndexHarness,
  CitationIndexHarnessOptions,
} from "#__fixtures__/citation-index/test-harness.ts";
import { it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { afterEach, describe, expect } from "vitest";

import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { queryClientsFixture } from "@zotlit/plugin-services/core/query-client/__fixtures__/query-client.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import {
  inProcessClient,
  memoryOpener,
  seedWorksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { testReads } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import * as lookupEvents from "./lookup-service.ts";

import { changeSignal } from "#__fixtures__/change-signal.ts";
import { citationLookupFixture } from "#__fixtures__/citation-index.ts";
import {
  GROUP_KEY,
  TWIN_KEY,
  myLibraryRow,
  sameLibraryTwin,
  groupTwin,
  bothLibraries,
} from "#__fixtures__/citation-index/ambiguous.ts";
import {
  createCitationIndexHarness,
  DatabaseStub,
  groupLibrary,
  MY_LIBRARY_ID,
  KEY_A,
  KEY_B,
} from "#__fixtures__/citation-index/test-harness.ts";
import {
  LibraryScopeStub,
  personalLibrary,
} from "#__fixtures__/citation-index/test-harness.ts";

const queryClients: AsyncDisposable[] = [];
afterEach(async () => {
  for (const client of queryClients.splice(0))
    await client[Symbol.asyncDispose]();
});

async function fixture(
  options: {
    opening?: Promise<void>;
    wrap?: (client: ZoteroReadsClient) => ZoteroReadsClient;
  } = {},
) {
  let key = "first";
  const opener = memoryOpener(() =>
    seedWorksSql([{ itemID: 1, key: "ITEMKEY1", citationKey: key }]),
  );
  const shared = testReads(
    Effect.gen(function* () {
      yield* Effect.promise(() => options.opening ?? Promise.resolve());
      const client = yield* inProcessClient(layerRcRef(opener.open));
      yield* client
        .Libraries({})
        .pipe(cannotFail("The in-memory database answers Libraries"));
      return options.wrap?.(client) ?? client;
    }),
  );
  queryClients.push(shared);
  const queryClient = queryClientsFixture();
  queryClients.push(queryClient);
  const libraryScope = new LibraryScopeStub([personalLibrary()]);
  const reads = await citationLookupFixture({
    queryClient,
    libraryScope,
    reads: {
      ...shared,
      current: Effect.succeed({
        state: "ready" as const,
        error: null,
        moved: false,
        dbFileMissing: false,
        activeReadMode: null,
      }),
    },
  });
  return {
    reads,
    shared,
    libraryScope,
    async change(next: string) {
      key = next;
      await shared.ready;
      await shared.bridge.runPromise(shared.refresh);
    },
  };
}

const request = {
  citekeys: ["first", "second", "third"],
  indexedKeys: ["ITEMKEY1"],
};

it.effect(
  "keeps a source change during startup and answers from the latest source",
  () =>
    Effect.promise(async () => {
      const opening = Promise.withResolvers<void>();
      const source = await fixture({ opening: opening.promise });
      await using reads = source.reads;
      const changing = source.change("second");
      opening.resolve();
      await changing;
      const answer = await reads.bridge.runPromise(reads.read(request));
      expect(answer.resolve("first")).toEqual({ kind: "missing" });
      expect(answer.citekeyOf("ITEMKEY1")).toBe("second");
    }),
);

it.effect("refetches an observed answer when shared reads change", () =>
  Effect.promise(async () => {
    const source = await fixture();
    await using lookup = source.reads;
    const changed = changeSignal();
    using view = lookup.bridge.runSync(lookup.observe(changed.notify));
    view.set(request);
    await changed.until(() => view.current?.status === "fresh");
    const previous = view.current!.value;
    await source.change("second");
    await changed.until(
      () => view.current?.value.citekeyOf("ITEMKEY1") === "second",
    );
    expect(previous.citekeyOf("ITEMKEY1")).toBe("first");
  }),
);

it.effect("waits for every overlapping refresh before reporting resolved", () =>
  Effect.promise(async () => {
    const refreshGate = () => ({
      started: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
      finished: Promise.withResolvers<void>(),
    });
    const first = refreshGate();
    const second = refreshGate();
    let calls = 0;
    const source = await fixture({
      wrap: (client) => ({
        ...client,
        CitationLookup: (request, options) => {
          const call = calls++;
          const refresh = call === 1 ? first : call === 2 ? second : null;
          if (refresh === null) return client.CitationLookup(request, options);
          refresh.started.resolve();
          return Effect.promise(() => refresh.release.promise).pipe(
            Effect.andThen(client.CitationLookup(request, options)),
            Effect.ensuring(Effect.sync(() => refresh.finished.resolve())),
          );
        },
      }),
    });
    await using lookup = source.reads;
    await lookup.bridge.runPromise(lookup.whenResolved);

    await source.change("second");
    await first.started.promise;
    await source.change("third");
    await second.started.promise;

    const waiting = lookup.runtime.runFork(lookup.whenResolved);
    const secondApplied = lookup.bridge.runPromise(
      Stream.runHead(
        lookup.changes.pipe(Stream.filter((state) => state.status === "fresh")),
      ),
    );
    second.release.resolve();
    await second.finished.promise;
    await secondApplied;
    const resolvedBeforeFirstFinished = waiting.pollUnsafe() !== undefined;

    first.release.resolve();
    await first.finished.promise;
    await lookup.runtime.runPromise(Fiber.join(waiting));
    expect(resolvedBeforeFirstFinished).toBe(false);
  }),
);

it.effect("marks observed answers failed when shared reads degrade", () =>
  Effect.promise(async () => {
    await using h = await createCitationIndexHarness({});
    const changed = changeSignal();
    using view = h.lookup.bridge.runSync(h.lookup.observe(changed.notify));
    view.set({ citekeys: ["doe2024"] });
    await changed.until(() => view.current?.status === "fresh");
    const previous = view.current!.value;
    h.db.degrade();
    await h.lookup.bridge.runPromise(
      Stream.runDrain(
        h.lookup.changes.pipe(
          Stream.filter((state) => state.status === "failed"),
          Stream.take(1),
        ),
      ),
    );
    await changed.until(() => view.current?.status === "failed");
    expect(view.current!.value).toBe(previous);
    await expect(
      h.lookup.bridge.runPromise(h.lookup.read({ citekeys: ["doe2024"] })),
    ).rejects.toThrow();
  }),
);

it.effect(
  "keeps observed answers fresh when shared reads degrade with a served client",
  () =>
    Effect.promise(async () => {
      await using h = await createCitationIndexHarness({});
      const changed = changeSignal();
      using view = h.lookup.bridge.runSync(h.lookup.observe(changed.notify));
      view.set({ citekeys: ["doe2024"] });
      await changed.until(() => view.current?.status === "fresh");
      const watching = h.lookup.bridge.runPromise(
        h.lookup.changes.pipe(
          Stream.map(({ status }) => status),
          Stream.takeUntil((status, index) => index > 0 && status === "fresh"),
          Stream.runCollect,
        ),
      );
      h.db.degrade({ served: true });
      h.db.notifyChanged();
      expect(await watching).toEqual(["fresh", "revalidating", "fresh"]);
    }),
);

const harnesses: CitationIndexHarness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0).reverse()) await h[Symbol.asyncDispose]();
});
async function makeHarness(
  documents: Record<string, string>,
  options: CitationIndexHarnessOptions = {},
): Promise<CitationIndexHarness> {
  const h = await createCitationIndexHarness(documents, options);
  harnesses.push(h);
  return h;
}

describe("Citation Lookup held reads", () => {
  it.effect(
    "keeps a previous requested answer while a changed request fails",
    () =>
      Effect.promise(async () => {
        const { lookup, citekeys, db } = await makeHarness({});
        const changed = changeSignal();
        using view = lookup.bridge.runSync(lookup.observe(changed.notify));
        view.set({ citekeys: ["doe2024"] });
        await changed.until(() => view.current?.status === "fresh");
        const previous = view.current!.value;
        citekeys.error = new Error("unavailable");
        db.notifyChanged();
        await changed.until(() => view.current?.status === "failed");
        view.set({ citekeys: ["doe2024", "newKey"] });
        expect(view.current?.value).toBe(previous);
        expect(view.current?.status).toBe("revalidating");
        await changed.until(() => view.current?.status === "failed");
        expect(view.current?.value).toBe(previous);
      }),
  );

  it.effect(
    "answers only the requested forward and reverse keys in one resolution revision",
    () =>
      Effect.promise(async () => {
        const { lookup } = await makeHarness({});
        const answer = await lookup.bridge.runPromise(
          lookup.read({
            citekeys: ["doe2024", "absent"],
            indexedKeys: [KEY_B],
          }),
        );
        expect(answer.resolve("doe2024")).toMatchObject({
          kind: "unique",
          item: { indexedKey: KEY_A },
        });
        expect(answer.resolve("absent")).toEqual({ kind: "missing" });
        expect(() => answer.resolve("roe2025")).toThrow("roe2025");
        expect(answer.citekeyOf(KEY_B)).toBe("roe2025");
        expect(() => answer.citekeyOf(KEY_A)).toThrow(KEY_A);
        expect(answer.revision).toBeTruthy();
      }),
  );

  it.effect(
    "discovers Libraries from the pinned read and applies scope by stable identity",
    () =>
      Effect.promise(async () => {
        const libraryScope = new LibraryScopeStub([
          personalLibrary(),
          groupLibrary(),
        ]);
        libraryScope.select([groupLibrary()]);
        const { lookup, db, citekeys } = await makeHarness(
          {},
          { libraryScope },
        );
        db.libraries = () => [
          personalLibrary(8),
          groupLibrary({ libraryID: 9 }),
          groupLibrary({ libraryID: 10, groupID: 12 }),
        ];
        citekeys.rows = [
          {
            itemID: 1,
            libraryID: 8,
            key: "PERSONAL",
            indexedKey: "PERSONAL",
            citekey: "shared",
          },
          {
            itemID: 2,
            libraryID: 9,
            key: "GROUPKEY",
            indexedKey: "GROUPKEYg7",
            citekey: "shared",
          },
          {
            itemID: 3,
            libraryID: 10,
            key: "NEWGROUP",
            indexedKey: "NEWGROUPg12",
            citekey: "newGroup",
          },
        ];
        db.notifyChanged();
        await lookup.bridge.runPromise(lookup.whenResolved);
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["shared"] }),
            )
          ).resolve("shared"),
        ).toMatchObject({
          kind: "unique",
          item: { indexedKey: "GROUPKEYg7" },
        });
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ indexedKeys: ["NEWGROUPg12"] }),
            )
          ).citekeyOf("NEWGROUPg12"),
        ).toBe("newGroup");
      }),
  );

  it.effect(
    "stays unresolved before the snapshot is warm, then resolves once the read settles",
    () =>
      Effect.promise(async () => {
        const db = new DatabaseStub({ readyImmediately: false });
        const { lookup } = await makeHarness({}, { db, notes: false });

        using observation = lookup.bridge.runSync(lookup.observe(() => {}));
        observation.set({ citekeys: ["doe2024"] });
        expect(observation.current).toBeNull();
        const waiting = lookup.bridge.runPromise(lookup.whenResolved);

        db.settle();
        await waiting;

        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024"] }),
            )
          ).resolve("doe2024"),
        ).toEqual({
          kind: "unique",
          item: {
            itemID: 1,
            libraryID: MY_LIBRARY_ID,
            key: KEY_A,
            indexedKey: KEY_A,
          },
        });
      }),
  );

  it.effect(
    "rebuilds on the database changed event, replacing the old key with the new one",
    () =>
      Effect.promise(async () => {
        const { lookup, citekeys, db } = await makeHarness(
          {},
          { notes: false },
        );
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024"] }),
            )
          ).resolve("doe2024")?.kind,
        ).toBe("unique");
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024b"] }),
            )
          ).resolve("doe2024b")?.kind,
        ).toBe("missing");

        citekeys.rows = citekeys.rows.map((row) =>
          row.citekey === "doe2024" ? { ...row, citekey: "doe2024b" } : row,
        );
        let notified = 0;
        subscribe(
          lookup.runtime,
          lookupEvents.lookupChanged(lookup),
          () => notified++,
        );

        db.notifyChanged();
        await lookup.bridge.runPromise(lookup.whenResolved);

        expect(notified).toBeGreaterThan(0);
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024"] }),
            )
          ).resolve("doe2024"),
        ).toEqual({ kind: "missing" });
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024b"] }),
            )
          ).resolve("doe2024b"),
        ).toMatchObject({
          kind: "unique",
          item: { itemID: 1, indexedKey: KEY_A },
        });
      }),
  );

  it.effect(
    "changes forward answers with scope and retains all-Library reverse answers",
    () =>
      Effect.promise(async () => {
        const libraryScope = new LibraryScopeStub([
          personalLibrary(),
          groupLibrary(),
        ]);
        const { lookup } = await makeHarness(
          {},
          { notes: false, libraryScope },
        );
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["roe2025"] }),
            )
          ).resolve("roe2025")?.kind,
        ).toBe("unique");
        libraryScope.select([personalLibrary()]);
        const narrowed = await lookup.bridge.runPromise(
          lookup.read({
            citekeys: ["roe2025"],
            indexedKeys: [KEY_B],
          }),
        );
        expect(narrowed.resolve("roe2025")).toEqual({ kind: "missing" });
        expect(narrowed.citekeyOf(KEY_B)).toBe("roe2025");
      }),
  );

  it.effect(
    "retains the selected answer after a refresh failure and rejects fresh reads",
    () =>
      Effect.promise(async () => {
        const { lookup, citekeys, db } = await makeHarness(
          {},
          { notes: false },
        );
        const changed = changeSignal();
        using view = lookup.bridge.runSync(lookup.observe(changed.notify));
        view.set({ citekeys: ["doe2024"] });
        await changed.until(() => view.current?.status === "fresh");
        const held = view.current!.value;
        citekeys.error = new Error("torn read");
        db.notifyChanged();
        await changed.until(() => view.current?.status === "failed");
        expect(view.current!.value).toBe(held);
        await expect(
          lookup.bridge.runPromise(lookup.read({ citekeys: ["doe2024"] })),
        ).rejects.toThrow();
        citekeys.error = null;
        await lookup.bridge.runPromise(lookup.read({ citekeys: ["doe2024"] }));
        await changed.until(() => view.current?.status === "fresh");
      }),
  );

  it.effect(
    "classifies two Items of one Library under the same key as ambiguous",
    () =>
      Effect.promise(async () => {
        const { lookup } = await makeHarness(
          {},
          { notes: false, citekeys: [myLibraryRow, sameLibraryTwin] },
        );

        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024"] }),
            )
          ).resolve("doe2024"),
        ).toEqual({
          kind: "ambiguous",
          candidates: [
            {
              itemID: 1,
              libraryID: MY_LIBRARY_ID,
              key: KEY_A,
              indexedKey: KEY_A,
            },
            {
              itemID: 2,
              libraryID: MY_LIBRARY_ID,
              key: TWIN_KEY,
              indexedKey: TWIN_KEY,
            },
          ],
        });
      }),
  );

  it.effect(
    "classifies Items of two Libraries as ambiguous, in canonical Library order",
    () =>
      Effect.promise(async () => {
        const { lookup } = await makeHarness(
          {},
          {
            notes: false,
            citekeys: [groupTwin, myLibraryRow],
            libraryScope: bothLibraries(),
          },
        );

        const resolved = (
          await lookup.bridge.runPromise(lookup.read({ citekeys: ["doe2024"] }))
        ).resolve("doe2024");
        expect(resolved?.kind).toBe("ambiguous");
        expect(
          resolved?.kind === "ambiguous"
            ? resolved.candidates.map((candidate) => candidate.indexedKey)
            : [],
        ).toEqual([KEY_A, GROUP_KEY]);
      }),
  );

  it.effect(
    "narrows an ambiguous key to unique when Library Scope drops a candidate",
    () =>
      Effect.promise(async () => {
        const libraryScope = bothLibraries();
        const { lookup } = await makeHarness(
          {},
          { notes: false, citekeys: [myLibraryRow, groupTwin], libraryScope },
        );
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024"] }),
            )
          ).resolve("doe2024")?.kind,
        ).toBe("ambiguous");

        libraryScope.select([personalLibrary()]);
        await lookup.bridge.runPromise(lookup.whenResolved);

        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024"] }),
            )
          ).resolve("doe2024"),
        ).toMatchObject({
          kind: "unique",
          item: { indexedKey: KEY_A },
        });
      }),
  );

  it.effect(
    "resolves an exact Indexed Key of a Library outside the scope",
    () =>
      Effect.promise(async () => {
        const libraryScope = bothLibraries();
        libraryScope.select([personalLibrary()]);
        const { lookup } = await makeHarness(
          {},
          { notes: false, citekeys: [myLibraryRow, groupTwin], libraryScope },
        );

        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ citekeys: ["doe2024"] }),
            )
          ).resolve("doe2024"),
        ).toMatchObject({ kind: "unique" });
        expect(
          (
            await lookup.bridge.runPromise(
              lookup.read({ indexedKeys: [GROUP_KEY] }),
            )
          ).citekeyOf(GROUP_KEY),
        ).toBe("doe2024");
      }),
  );
});

it.effect(
  "delivers a changed selection even when both answers have the same worker revision",
  () =>
    Effect.promise(async () => {
      await using h = await createCitationIndexHarness({});
      const changed = changeSignal();
      using view = h.lookup.bridge.runSync(h.lookup.observe(changed.notify));
      view.set({ citekeys: ["doe2024"] });
      await changed.until(() => view.current?.status === "fresh");
      const earlier = view.current!.value;
      view.set({ citekeys: ["roe2025"] });
      expect(view.current?.value).toBe(earlier);
      expect(view.current?.status).toBe("revalidating");
      await changed.until(() => view.current?.status === "fresh");
      expect(view.current!.value.revision).toBe(earlier.revision);
      expect(view.current!.value.resolve("roe2025").kind).toBe("unique");
      expect(() => view.current!.value.resolve("doe2024")).toThrow("doe2024");
    }),
);
