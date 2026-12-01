import { it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { expect } from "vitest";

import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";

import { databaseReady } from "./link.ts";

const settled = (state: Partial<ZoteroReadsState>) => {
  const reads: ZoteroReadsState = {
    state: "ready",
    error: null,
    moved: false,
    dbFileMissing: false,
    activeReadMode: null,
    ...state,
  };
  return { changes: Stream.make(reads) };
};

it.effect("treats a ready database as ready", () =>
  Effect.gen(function* () {
    const ready = yield* databaseReady(settled({}), "open");
    expect(ready).toBe(true);
  }),
);

it.effect("treats a degraded database with no client as not ready", () =>
  Effect.gen(function* () {
    const ready = yield* databaseReady(settled({ state: "degraded" }), "open");
    expect(ready).toBe(false);
  }),
);

it.effect("treats a degraded database that serves a client as ready", () =>
  Effect.gen(function* () {
    const ready = yield* databaseReady(
      settled({ state: "degraded", served: true }),
      "open",
    );
    expect(ready).toBe(true);
  }),
);
