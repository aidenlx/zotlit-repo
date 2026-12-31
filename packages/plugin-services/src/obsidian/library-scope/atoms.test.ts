import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Stream } from "effect";

import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { libraryScopeFixture } from "./__fixtures__/library-scope.ts";
import { libraryScopeRevisionAtom } from "./atoms.ts";
import { LIBRARY_SCOPE_KEY } from "./service.ts";

import { platformSettings } from "#__fixtures__/platform-settings.ts";

const MINE_AND_A_GROUP = `
  insert into libraries (libraryID, type) values (1, 'user'), (3, 'group');
  insert into groups (groupID, libraryID, name) values (200, 3, 'Lab');`;

it.effect(
  "moves one time for each choice of the person, and not when the start-up finds the libraries",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const client = Effect.map(
        inProcessClient(layerRcRef(memoryOpener(() => MINE_AND_A_GROUP).open)),
        (reads): ZoteroReadsClient => ({
          ...reads,
          Libraries: ((...request: Parameters<typeof reads.Libraries>) =>
            Effect.andThen(
              Deferred.await(started),
              reads.Libraries(...request),
            )) as ZoteroReadsClient["Libraries"],
        }),
      );
      const { runtime, service, settings, bridge } = yield* libraryScopeFixture(
        platformSettings,
        client,
      );
      const context = yield* Effect.promise(() => runtime.context());
      const registry = yield* Effect.acquireRelease(
        Effect.sync(() =>
          makeViewRegistry(context as Parameters<typeof makeViewRegistry>[0]),
        ),
        (each) => Effect.sync(() => each.dispose()),
      );
      const seen: number[] = [];
      registry.subscribe(libraryScopeRevisionAtom, (revision) =>
        seen.push(revision),
      );
      const searched = (count: number) =>
        service.changes.pipe(
          Stream.filter(({ current }) => current?.available.length === count),
          Stream.runHead,
          Effect.andThen(Effect.replicateEffect(Effect.yieldNow, 20)),
        );

      yield* Deferred.succeed(started, undefined);
      yield* searched(2);
      expect(seen).toEqual([]);

      bridge.runSync(
        settings.update({ [LIBRARY_SCOPE_KEY]: MY_LIBRARY_SCOPE }),
      );
      yield* searched(1);
      expect(seen).toEqual([1]);

      bridge.runSync(settings.update({ [LIBRARY_SCOPE_KEY]: { mode: "all" } }));
      yield* searched(2);
      expect(seen).toEqual([1, 2]);
    }),
);
