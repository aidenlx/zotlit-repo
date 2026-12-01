import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  ManagedRuntime,
  References,
} from "effect";
import { describe, expect } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { LogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { readsStub } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadsApi,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { libraryTagNames, libraryTagNamesOf } from "./library-tag-names.ts";

import { ReadRefusalNotice } from "#obsidian/library-source/read-feedback.ts";

interface Logged {
  level: string;
  category: readonly string[];
  annotations: Readonly<Record<string, unknown>>;
}

function captureLogs() {
  const logged: Logged[] = [];
  const layer = Logger.layer([
    Logger.make(({ logLevel, fiber }) => {
      logged.push({
        level: logLevel,
        category: fiber.getRef(LogCategory),
        annotations: fiber.getRef(References.CurrentLogAnnotations),
      });
    }),
  ]);
  return { logged, layer };
}

const WARNING = { level: "Warn", category: ["database", "library-tag-names"] };

const GROUP_KEY = "ABCD2345g42";

const ready: ZoteroReadsState = {
  state: "ready",
  error: null,
  moved: false,
  dbFileMissing: false,
  activeReadMode: null,
};

const degraded: ZoteroReadsState = {
  ...ready,
  state: "degraded",
};

function readsOf(
  current: ZoteroReadsState,
  snapshot: ZoteroReadsApi,
): ZoteroReads["Service"] {
  return stubService<ZoteroReads["Service"]>("ZoteroReads", {
    current: Effect.succeed(current),
    snapshot: Effect.succeed(snapshot),
  });
}

function snapshotOf(
  libraries: () => Effect.Effect<
    readonly { libraryID: number; groupID: number | null }[],
    DbUnavailable
  >,
  tagNames = (): Effect.Effect<readonly string[], DbUnavailable> =>
    Effect.succeed([]),
): {
  api: ZoteroReadsApi;
  libraryCalls: object[];
  tagNameCalls: object[];
} {
  const libraryCalls: object[] = [];
  const tagNameCalls: object[] = [];
  return {
    api: readsStub({
      Libraries: (input: Parameters<ZoteroReadsApi["Libraries"]>[0]) => {
        libraryCalls.push(input);
        return libraries();
      },
      TagNames: (input: Parameters<ZoteroReadsApi["TagNames"]>[0]) => {
        tagNameCalls.push(input);
        return tagNames();
      },
    }),
    libraryCalls,
    tagNameCalls,
  };
}

describe("libraryTagNames", () => {
  it.effect(
    "requests refusal feedback for the tag editor's library and tag reads",
    () =>
      Effect.gen(function* () {
        const snapshot = snapshotOf(
          () =>
            Effect.map(ReadRefusalNotice, (requested) =>
              requested ? [{ libraryID: 7, groupID: 42 }] : [],
            ),
          () =>
            Effect.map(ReadRefusalNotice, (requested) =>
              requested ? ["visible"] : [],
            ),
        );
        const libraryTagNamesResult = yield* libraryTagNames(
          readsOf(ready, snapshot.api),
          GROUP_KEY,
        );
        expect(libraryTagNamesResult).toEqual(["visible"]);
      }),
  );
  it.effect(
    "returns the tag names while a degraded source serves a client",
    () =>
      Effect.gen(function* () {
        const snapshot = snapshotOf(
          () => Effect.succeed([{ libraryID: 7, groupID: 42 }]),
          () => Effect.succeed(["history"]),
        );

        const libraryTagNamesResult = yield* libraryTagNames(
          readsOf({ ...degraded, served: true }, snapshot.api),
          GROUP_KEY,
        );
        expect(libraryTagNamesResult).toEqual(["history"]);
      }),
  );

  it.effect("returns no tags while the database is degraded", () =>
    Effect.gen(function* () {
      const snapshot = snapshotOf(() => Effect.succeed([]));

      const libraryTagNamesResult = yield* libraryTagNames(
        readsOf(degraded, snapshot.api),
        GROUP_KEY,
      );
      expect(libraryTagNamesResult).toEqual([]);
      expect(snapshot.libraryCalls).toEqual([]);
    }),
  );

  it.effect("returns no tags and warns when a read fails", () =>
    Effect.gen(function* () {
      const failure = DbUnavailable.make({ message: "database unavailable" });
      const snapshot = snapshotOf(() => Effect.fail(failure));
      const { logged, layer } = captureLogs();

      const libraryTagNamesResult = yield* libraryTagNames(
        readsOf(ready, snapshot.api),
        GROUP_KEY,
      ).pipe(Effect.provide(layer));
      expect(libraryTagNamesResult).toEqual([]);
      expect(logged).toEqual([
        {
          ...WARNING,
          annotations: { annotationKey: GROUP_KEY, error: failure },
        },
      ]);
    }),
  );

  it.effect("returns no tags and warns when a read dies", () =>
    Effect.gen(function* () {
      const defect = new Error("read crashed");
      const snapshot = snapshotOf(() =>
        cannotFail("The test makes the read crash", defect),
      );
      const { logged, layer } = captureLogs();

      const libraryTagNamesResult = yield* libraryTagNames(
        readsOf(ready, snapshot.api),
        GROUP_KEY,
      ).pipe(Effect.provide(layer));
      expect(libraryTagNamesResult).toEqual([]);
      expect(logged).toEqual([
        {
          ...WARNING,
          annotations: {
            annotationKey: GROUP_KEY,
            error: objectContaining({
              message: "The test makes the read crash",
              cause: defect,
            }),
          },
        },
      ]);
    }),
  );

  it.effect("returns the tag names for the Annotation's library", () =>
    Effect.gen(function* () {
      const snapshot = snapshotOf(
        () => Effect.succeed([{ libraryID: 7, groupID: 42 }]),
        () => Effect.succeed(["history", "method"]),
      );

      const libraryTagNamesResult = yield* libraryTagNames(
        readsOf(ready, snapshot.api),
        GROUP_KEY,
      );
      expect(libraryTagNamesResult).toEqual(["history", "method"]);
      expect(snapshot.libraryCalls).toEqual([{}]);
      expect(snapshot.tagNameCalls).toEqual([{ libraryID: 7 }]);
    }),
  );

  it.effect("passes a read's interrupt on without a warning", () =>
    Effect.gen(function* () {
      const snapshot = snapshotOf(
        () => Effect.succeed([{ libraryID: 7, groupID: 42 }]),
        () => Effect.interrupt,
      );
      const { logged, layer } = captureLogs();

      const exit = yield* Effect.exit(
        libraryTagNames(readsOf(ready, snapshot.api), GROUP_KEY).pipe(
          Effect.provide(layer),
        ),
      );

      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(logged).toEqual([]);
    }),
  );

  it.effect("logs no warning when the lookup is interrupted", () =>
    Effect.gen(function* () {
      const reading = yield* Deferred.make<void>();
      const snapshot = snapshotOf(
        () => Effect.succeed([{ libraryID: 7, groupID: 42 }]),
        () =>
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Effect.never),
          ),
      );
      const { logged, layer } = captureLogs();
      const lookup = yield* Effect.forkChild(
        libraryTagNames(readsOf(ready, snapshot.api), GROUP_KEY).pipe(
          Effect.provide(layer),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(reading);

      yield* Fiber.interrupt(lookup);

      const lookupResult = yield* Fiber.await(lookup);
      expect(Exit.hasInterrupts(lookupResult)).toBe(true);
      expect(logged).toEqual([]);
    }),
  );
});

it.effect("libraryTagNamesOf resolves an empty list after disposal", () =>
  Effect.gen(function* () {
    let open = true;
    const snapshot = snapshotOf(
      () =>
        open
          ? Effect.succeed([{ libraryID: 7, groupID: 42 }])
          : Effect.fail(DbUnavailable.make({ message: "closed" })),
      () => Effect.succeed(["history"]),
    );
    const reads = readsOf(ready, snapshot.api);
    const { logged, layer } = captureLogs();
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        Layer.effect(
          ZoteroReads,
          Effect.acquireRelease(Effect.succeed(reads), () =>
            Effect.sync(() => {
              open = false;
            }),
          ),
        ),
        layer,
      ),
    );
    yield* Effect.promise(() => runtime.context());
    const tagsOf = libraryTagNamesOf(reads, effectBridge(runtime));

    const tags = yield* Effect.promise(() => tagsOf(GROUP_KEY));
    expect(tags).toEqual(["history"]);

    yield* runtime.disposeEffect;

    const tagsAfterDispose = yield* Effect.promise(() => tagsOf(GROUP_KEY));
    expect(tagsAfterDispose).toEqual([]);
    const error: unknown = expect.any(DbUnavailable);
    expect(logged).toEqual([
      {
        ...WARNING,
        annotations: {
          annotationKey: GROUP_KEY,
          error,
        },
      },
    ]);
  }),
);
