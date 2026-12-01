import type { NoteFeatureSources } from "#__fixtures__/note-feature/note-feature.ts";
import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Scope,
  Stream,
} from "effect";
import { TFile } from "obsidian";
import { describe, expect } from "vitest";

import type { Item } from "@zotlit/db";
import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { readsAnswering } from "@zotlit/zotero-reads/__fixtures__/reads.ts";

import { layerNoteFeature, makeCreateGate, NoteFeature } from "./service.ts";
import type { CreateNoteResult } from "./types.ts";

import { noteFeatureServices } from "#__fixtures__/note-feature/note-feature.ts";
import { NoteWriteAborted } from "#obsidian/note-feature/errors.ts";

const ITEM = stubService<Item>("Item", { itemID: 1, indexedKey: "ABCD2345" });

function noteAt(path: string): TFile {
  const file = new TFile();
  file.path = path;
  return file;
}

const gateServices = Layer.mergeAll(
  Layer.mock(NoteIndex, { getNotesByItemKey: () => Effect.succeed([]) }),
  Layer.mock(Vault, { getAbstractFileByPath: () => Effect.succeed(null) }),
  Layer.mock(MetadataCache, {}),
);

describe("the create gate", () => {
  it.effect(
    "makes a create for a key in progress wait, then refuses it for the note the first created",
    () =>
      Effect.gen(function* () {
        const release = yield* Deferred.make<void>();
        const file = noteAt("Paper.md");
        const gate = yield* makeCreateGate((_item, options) =>
          Effect.gen(function* () {
            yield* Deferred.await(release);
            yield* options.onFileCreated(file);
            return { outcome: "created", file } satisfies CreateNoteResult;
          }),
        );
        const first = yield* gate(ITEM, {}).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const second = yield* gate(ITEM, {}).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.succeed(release, undefined);

        const firstResult = yield* Fiber.join(first);
        expect(firstResult).toEqual({ outcome: "created", file });
        const secondResult = yield* Fiber.join(second);
        expect(secondResult).toMatchObject({
          outcome: "refused",
        });
      }).pipe(Effect.provide(gateServices)),
  );

  it.effect(
    "fails a waiting create with the failure of the one it waited on",
    () =>
      Effect.gen(function* () {
        const release = yield* Deferred.make<void>();
        const failure = NoteWriteAborted.make({
          path: "Paper.md",
          cause: new Error("Render failed"),
        });
        const gate = yield* makeCreateGate(() =>
          Deferred.await(release).pipe(Effect.andThen(Effect.fail(failure))),
        );
        const first = yield* gate(ITEM, {}).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const second = yield* gate(ITEM, {}).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.succeed(release, undefined);

        const firstResult = yield* Fiber.await(first);
        expect(firstResult).toStrictEqual(Exit.fail(failure));
        const secondResult = yield* Fiber.await(second);
        expect(secondResult).toStrictEqual(Exit.fail(failure));
      }).pipe(Effect.provide(gateServices)),
  );

  it.effect(
    "frees the key of an interrupted create, and runs the create that waited on it",
    () =>
      Effect.gen(function* () {
        const file = noteAt("Paper.md");
        let writes = 0;
        const gate = yield* makeCreateGate(() =>
          Effect.suspend(() =>
            ++writes === 1
              ? Effect.never
              : Effect.succeed({
                  outcome: "created",
                  file,
                } satisfies CreateNoteResult),
          ),
        );
        const first = yield* gate(ITEM, {}).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const waiting = yield* gate(ITEM, {}).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Fiber.interrupt(first);

        const waitingResult = yield* Fiber.join(waiting);
        expect(waitingResult).toEqual({
          outcome: "created",
          file,
        });
        expect(writes).toBe(2);
      }).pipe(Effect.provide(gateServices)),
  );
});

describe("NoteFeature.changes", () => {
  it.effect("delivers what is reported, and ends when the layer closes", () =>
    Effect.gen(function* () {
      const host = createObsidianHost();
      const reads = readsAnswering({});
      const sources = stubService<NoteFeatureSources>("NoteFeatureSources", {
        zoteroReads: { reads, snapshot: Effect.succeed(reads) },
        app: {
          ...host.app,
          fileManager: new MemoryFileManager(),
        },
      });
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        layerNoteFeature.pipe(Layer.provide(noteFeatureServices(sources))),
        scope,
      );
      const feature = Context.get(context, NoteFeature);
      const heard = yield* Stream.runCollect(feature.changes).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const summary = { zotero: 1, unchecked: 0, unavailable: 0 };
      yield* feature.reportExcerptImages(summary);
      yield* Scope.close(scope, Exit.void);

      const heardResult = yield* Fiber.join(heard);
      expect(heardResult).toEqual([
        { _tag: "excerpt-images-reported", payload: summary },
      ]);
    }),
  );
});
