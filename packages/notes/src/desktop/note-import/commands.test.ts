import { it } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Stream,
} from "effect";
import type { App } from "obsidian";
import { describe, expect } from "vitest";

import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadsApi,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import type { BatchImportPorts } from "./batch-import.ts";
import {
  importAllNotes,
  importChildNotes,
  layerNoteImportCommands,
} from "./commands.ts";
import { NoteImporter } from "./service.ts";
import type { NoteImportView } from "./view.ts";

import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";

const app = stubService<App>("App", {});
const ports: BatchImportPorts = {
  view: stubService<NoteImportView>("NoteImportView", {}),
  bridge: stubService<BatchImportPorts["bridge"]>("EffectBridge", {}),
};

function servicesWith(
  state: ZoteroReadsState["state"],
  snapshot: ZoteroReads["Service"]["snapshot"],
) {
  return Layer.mergeAll(
    unimplementedProfileDialogServices,
    Layer.mock(MetadataCache, {}),
    Layer.mock(NoteImporter, {}),
    Layer.mock(ZoteroReads, {
      current: Effect.succeed(
        stubService<ZoteroReadsState>("ZoteroReadsState", { state }),
      ),
      changes: Stream.fromEffect(
        Effect.succeed(
          stubService<ZoteroReadsState>("ZoteroReadsState", { state }),
        ),
      ),
      reads: stubService<ZoteroReadsApi>("ZoteroReads.reads", {}),
      snapshot,
    }),
  );
}

const unavailable = DbUnavailable.make({ message: "database unavailable" });

describe("Import all notes", () => {
  it.effect("answers the import's outcome", () =>
    Effect.gen(function* () {
      const result = yield* importAllNotes(ports, app).pipe(
        Effect.provide(servicesWith("loading", Effect.never)),
      );
      expect(result).toEqual({ outcome: "db-unavailable" });
    }),
  );

  it.effect("fails with the error the import failed with", () =>
    Effect.gen(function* () {
      const exit = yield* importAllNotes(ports, app).pipe(
        Effect.provide(servicesWith("ready", Effect.fail(unavailable))),
        Effect.exit,
      );
      expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toBe(
        unavailable,
      );
    }),
  );

  it.effect("gives no outcome when it is interrupted", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const fiber = yield* importAllNotes(ports, app).pipe(
        Effect.provide(
          servicesWith(
            "ready",
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Effect.never),
            ),
          ),
        ),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(fiber);
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true,
      );
    }),
  );
});

describe("Import child notes", () => {
  it.effect("answers the import's outcome", () =>
    Effect.gen(function* () {
      const result = yield* importChildNotes(ports, app, "ABCD2345").pipe(
        Effect.provide(servicesWith("loading", Effect.never)),
      );
      expect(result).toEqual({ outcome: "db-unavailable" });
    }),
  );

  it.effect("fails with the error the import failed with", () =>
    Effect.gen(function* () {
      const exit = yield* importChildNotes(ports, app, "ABCD2345").pipe(
        Effect.provide(servicesWith("ready", Effect.fail(unavailable))),
        Effect.exit,
      );
      expect(Option.getOrUndefined(Exit.findErrorOption(exit))).toBe(
        unavailable,
      );
    }),
  );

  it.effect("gives no outcome when it is interrupted", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const fiber = yield* importChildNotes(ports, app, "ABCD2345").pipe(
        Effect.provide(
          servicesWith(
            "ready",
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Effect.never),
            ),
          ),
        ),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(fiber);
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true,
      );
    }),
  );
});

it.effect("registers both commands on the plugin while the layer is up", () =>
  Effect.gen(function* () {
    const host = testPluginHost({ app });
    yield* Layer.build(
      layerNoteImportCommands({ view: ports.view }).pipe(
        Layer.provide(
          Layer.merge(host.layer, servicesWith("loading", Effect.never)),
        ),
      ),
    );
    expect(host.commands.get("import-all-notes")?.name).toBe(
      m.command_import_all_notes_name(),
    );
    expect(host.commands.get("import-child-notes")?.name).toBe(
      m.command_import_child_notes_name(),
    );
  }),
);
