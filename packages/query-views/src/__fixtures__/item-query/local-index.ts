import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import type { Scope } from "effect";
import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createFixtureSchema } from "@zotlit/db-testing";
import { FIXTURE_LIBRARY } from "@zotlit/zotero-reads/__fixtures__/full-text-search.ts";
import { fileConfig } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { unitsBuilt } from "@zotlit/zotero-reads/__fixtures__/unit-library.ts";
import type {
  FileReadsConfig,
  SearchIndexState,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import type { LocalItemSearchOptions } from "@zotlit/zotero-reads/desktop/local-search.ts";
import { layerLocalItemSearch } from "@zotlit/zotero-reads/desktop/local-search.ts";
import { snapshotRevision } from "@zotlit/zotero-reads/desktop/snapshot-revision.ts";
import { layerSource } from "@zotlit/zotero-reads/desktop/source.ts";
import { makeInProcessClient } from "@zotlit/zotero-reads/worker/in-process.ts";

import { makeQueryJobRunner } from "#worker/item-query/job.ts";

/** The reason that a suite of the local search index does not run on this host, for its name. */
export const localIndexSkip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

/** A local Zotero database with the seed, in a new folder of the directory, with its search index beside it. */
export function localZoteroFile(
  directory: string,
  seed: string,
): FileReadsConfig {
  const databasePath = join(
    mkdtempSync(join(directory, "zotero-")),
    "zotero.sqlite",
  );
  using db = new DatabaseSync(databasePath);
  createFixtureSchema(db);
  db.exec(seed);
  return {
    ...fileConfig(databasePath, null),
    searchIndex: {
      library: FIXTURE_LIBRARY!,
      version: 1,
      path: join(databasePath, "..", "search.sqlite"),
    },
  };
}

export const openLocal = (
  config: FileReadsConfig,
  options: LocalItemSearchOptions = {},
): Effect.Effect<ZoteroReadsClient, never, Scope.Scope> =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      layerSource({ initial: config }).pipe(
        Layer.provideMerge(NodeFileSystem.layer),
      ),
    );
    return yield* makeInProcessClient({
      snapshotRevision,
      itemSearch: layerLocalItemSearch(config, options),
      queryJobs: makeQueryJobRunner({ meter: {} }),
    }).pipe(Effect.provideContext(services));
  });

export const indexIs = (
  reads: ZoteroReadsClient,
  wanted: (state: SearchIndexState) => boolean,
) =>
  Effect.gen(function* () {
    const subscribed = yield* Deferred.make<void>();
    const reached = yield* reads.Changes().pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.filter(
        (event) => event._tag === "search-index" && wanted(event.state),
      ),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Deferred.await(subscribed);
    const now = yield* reads.SearchIndexStatus();
    if (wanted(now)) return yield* Fiber.interrupt(reached);
    yield* Fiber.join(reached);
  });

export const isReady = (state: SearchIndexState) =>
  state._tag === "Ready" && !state.updating;

/** Opens the local index and waits until it is built and does not update. */
export const opened = (
  config: FileReadsConfig,
  options: LocalItemSearchOptions = {},
) =>
  Effect.gen(function* () {
    const reads = yield* openLocal(config, options);
    yield* unitsBuilt(reads);
    yield* indexIs(reads, isReady);
    return reads;
  });

interface Hold {
  on: boolean;
  held: Deferred.Deferred<void>;
  release: Deferred.Deferred<void>;
}

/** A hold of an index build: while it is on, the build stops after its next slice until the hold is released. */
export const makeHold = Effect.gen(function* () {
  const hold: Hold = {
    on: false,
    held: yield* Deferred.make<void>(),
    release: yield* Deferred.make<void>(),
  };
  return {
    hold,
    betweenSlices: Effect.suspend(() =>
      hold.on
        ? Effect.andThen(
            Deferred.succeed(hold.held, undefined),
            Deferred.await(hold.release),
          )
        : Effect.yieldNow,
    ),
  };
});

export const released = (hold: Hold) =>
  Effect.suspend(() => {
    hold.on = false;
    return Deferred.succeed(hold.release, undefined);
  });

/** Holds the index at its next slice; a slice that it holds now stays held. */
export const rearmed = (hold: Hold) =>
  Effect.gen(function* () {
    hold.held = yield* Deferred.make<void>();
    hold.release = yield* Deferred.make<void>();
  });

/** Lets the index write slice after slice, and keeps it held at the first slice after which it has reached the state. */
export const heldWhen = <E>(hold: Hold, reached: Effect.Effect<boolean, E>) =>
  Effect.gen(function* () {
    yield* Deferred.await(hold.held);
    while (!(yield* reached)) {
      const release = hold.release;
      yield* rearmed(hold);
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(hold.held);
    }
  });
