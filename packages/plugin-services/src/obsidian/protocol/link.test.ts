import { it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { expect } from "vitest";

import type { ZoteroReadsState } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { databaseProblem } from "./link.ts";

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
    const problem = yield* databaseProblem(settled({}), "open");
    expect(problem).toBeNull();
  }),
);

it.effect("treats a degraded database with no client as not ready", () =>
  Effect.gen(function* () {
    const problem = yield* databaseProblem(
      settled({ state: "degraded" }),
      "open",
    );
    expect(problem).not.toBeNull();
  }),
);

it.effect("gives the Resource Pack as the problem when it is the cause", () =>
  Effect.gen(function* () {
    const pack = { kind: "pack-absent" } as const;
    const problem = yield* databaseProblem(
      settled({
        state: "degraded",
        error: DbUnavailable.make({ message: "No worker", pack }),
      }),
      "open",
    );
    expect(problem).toEqual({ pack });
  }),
);

it.effect("treats a degraded database that serves a client as ready", () =>
  Effect.gen(function* () {
    const problem = yield* databaseProblem(
      settled({ state: "degraded", served: true }),
      "open",
    );
    expect(problem).toBeNull();
  }),
);
