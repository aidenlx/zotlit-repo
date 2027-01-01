import { it } from "@effect/vitest";
import { Queue, Stream } from "effect";
import { Effect } from "effect";
import { expect, vi } from "vitest";

import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { libraryScopeFixture } from "./__fixtures__/library-scope.ts";
import type { LibraryScopeState } from "./service.ts";
import { scopeChanges } from "./service.ts";
import { LIBRARY_SCOPE_KEY } from "./service.ts";

import { platformSettings } from "#__fixtures__/platform-settings.ts";

const client = () =>
  inProcessClient(
    layerRcRef(
      memoryOpener(
        () =>
          "insert into libraries (libraryID, type) values (1, 'user'); insert into libraries (libraryID, type) values (3, 'group'); insert into groups (groupID, libraryID, name) values (200, 3, 'Lab');",
      ).open,
    ),
  );

it.effect("a throwing subscriber receives both immediate changes", () =>
  Effect.gen(function* () {
    const f = yield* libraryScopeFixture(platformSettings, client());
    const changes: LibraryScopeState[] = [];
    const delivered = yield* Queue.unbounded<void>();
    const off = subscribe(
      f.runtime,
      Stream.drop(f.service.changes, 1),
      (state) => {
        changes.push(state);
        Queue.offerUnsafe(delivered, undefined);
        if (changes.length === 1) throw new Error("listener failed");
      },
    );
    f.bridge.runSync(
      f.settings.update({
        [LIBRARY_SCOPE_KEY]: {
          mode: "selected",
          libraries: [{ type: "personal" }],
        },
      }),
    );
    f.bridge.runSync(
      f.settings.update({
        [LIBRARY_SCOPE_KEY]: {
          mode: "selected",
          libraries: [{ type: "group", groupID: 200 }],
        },
      }),
    );
    yield* Queue.take(delivered);
    yield* Queue.take(delivered);
    expect(
      changes.map((state) =>
        state.current?.available.map((library) => library.libraryID),
      ),
    ).toEqual([[1], [3]]);
    off();
    f.bridge.runSync(
      f.settings.update({ [LIBRARY_SCOPE_KEY]: { mode: "all" } }),
    );
    yield* Stream.runHead(
      Stream.filter(
        f.service.changes,
        (state) => state.current?.mode === "all",
      ),
    );
    expect(changes).toHaveLength(2);
  }),
);

it.effect("all adapter methods remain safe after whole-runtime disposal", () =>
  Effect.gen(function* () {
    const f = yield* libraryScopeFixture(platformSettings, client());
    const before = f.bridge.runSync(f.service.current);
    const rows = f.bridge.runSync(f.service.libraryRows);
    const listener = vi.fn();
    subscribe(f.runtime, Stream.drop(f.service.changes, 1), listener);
    yield* Effect.promise(() => f.close());
    expect(f.bridge.runSync(f.service.current)).toBe(before);
    expect(f.bridge.runSync(f.service.libraries)).toEqual(before?.available);
    expect(f.bridge.runSync(f.service.libraryRows)).toBeNull();
    expect(f.bridge.runSync(f.service.effective)).toEqual({ mode: "all" });
    expect(f.bridge.runSync(f.service.resolveLibraries(rows!))).toEqual(before);
    subscribe(f.runtime, Stream.drop(f.service.changes, 1), listener)();
    subscribe(
      f.runtime,
      scopeChanges(f.service.changes).pipe(
        Stream.map((state) => state.current),
      ),
      listener,
    )();
    subscribe(
      f.runtime,
      f.service.changes.pipe(
        Stream.map((state) => state.all),
        Stream.changes,
        Stream.drop(1),
        Stream.map(() => undefined),
      ),
      listener,
    )();
    f.bridge.runSync(
      f.settings.update({
        [LIBRARY_SCOPE_KEY]: { mode: "selected", libraries: [] },
      }),
    );
    expect(listener).not.toHaveBeenCalled();
  }),
);
