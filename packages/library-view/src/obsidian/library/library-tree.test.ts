import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { expect } from "vitest";

import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { QueryService } from "@zotlit/query-views/obsidian/item-query/service.ts";
import type { QueryViewOutcome } from "@zotlit/query-views/worker/item-query/query-view.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";
import { noWorker } from "@zotlit/zotero-reads/client/settle-on-stop.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";

import type { LibraryNode } from "./document.ts";
import { nodeKey } from "./document.ts";
import { LibraryTree } from "./library-tree.tsx";

import { libraryScopeLayer, makeLibraryHost } from "#__fixtures__/library.ts";
import { waitForRead } from "#obsidian/library/model.ts";

const READY: ZoteroReadsState = {
  state: "ready",
  error: null,
  moved: false,
  dbFileMissing: false,
  activeReadMode: null,
};

const NO_COUNTS: QueryViewOutcome = {
  kind: "result",
  result: {
    libraries: [{ type: "personal" }],
    query: { filter: null, fields: [], sort: [], limit: null },
    returnedCount: 0,
    matchedCount: 0,
    truncated: false,
    warnings: [],
    rows: [],
  },
};

const SAVED: LibraryNode = {
  kind: "collection",
  library: { type: "personal" },
  path: ["Thesis", "Chapter 2"],
};

const openTreeOn = Effect.fnUntraced(function* (
  paths: readonly (readonly string[])[] | "read fails",
) {
  const api = stubService<ZoteroReads["Service"]["reads"]>("ZoteroReadsApi", {
    CollectionPaths: <
      const _AsQueue extends boolean = false,
      const Discard = false,
    >() =>
      paths === "read fails"
        ? Effect.fail(
            noWorker(
              DbUnavailable.make({ message: "The database worker failed" }),
            ),
          )
        : Effect.succeed(
            paths as Discard extends true
              ? void
              : readonly (readonly string[])[],
          ),
  });
  const host = yield* Effect.acquireDisposable(
    Effect.promise(() =>
      makeLibraryHost({
        services: Layer.mergeAll(
          libraryScopeLayer(),
          Layer.mock(QueryService, { run: () => Effect.succeed(NO_COUNTS) }),
          Layer.mock(ZoteroReads, {
            current: Effect.succeed(READY),
            changes: Stream.make(READY),
            events: Stream.empty,
            reads: api,
            snapshot: Effect.succeed(api),
          }),
        ),
      }),
    ),
  );
  const runner = makeViewRunner(host.registry);
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => runner[Symbol.asyncDispose]()),
  );
  const selected: LibraryNode[] = [];
  const pruned: ((key: string) => boolean)[] = [];
  const tree = new LibraryTree(
    { registry: host.registry, run: runner.run },
    stubService<ConstructorParameters<typeof LibraryTree>[1]>("TreeHost", {
      select: (node) => void selected.push(node),
      prune: (know) => void pruned.push(know),
    }),
  );
  tree.load();
  yield* Effect.addFinalizer(() => Effect.sync(() => tree.unload()));
  tree.show(SAVED);
  tree.refresh();
  tree.showListRead();
  yield* waitForRead(host.registry, tree.model.loaded);
  return { selected, know: (key: string) => pruned.every((know) => know(key)) };
});

it.effect(
  "keeps a saved Collection that the tree could not read the Collections for",
  () =>
    Effect.gen(function* () {
      const { selected, know } = yield* openTreeOn("read fails");
      expect(selected).toEqual([]);
      expect(know(nodeKey(SAVED))).toBe(true);
    }),
);

it.effect(
  "selects the Library in place of a saved Collection that a full read does not list",
  () =>
    Effect.gen(function* () {
      const { selected, know } = yield* openTreeOn([
        ["Thesis"],
        ["Thesis", "Chapter 1"],
      ]);
      expect(selected).toEqual([
        { kind: "library", library: { type: "personal" } },
      ]);
      expect(know(nodeKey(SAVED))).toBe(false);
      expect(
        know(
          nodeKey({
            kind: "collection",
            library: { type: "group", groupID: 7 },
            path: ["Shared"],
          }),
        ),
        "a Library the tree did not read keeps its Collections",
      ).toBe(true);
    }),
);
