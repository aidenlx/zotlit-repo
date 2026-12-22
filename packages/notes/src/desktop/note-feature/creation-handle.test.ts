import { Effect, Layer, ManagedRuntime } from "effect";
import type { App } from "obsidian";
import { TFile } from "obsidian";
import { expect, it, vi } from "vitest";

import type { Item } from "@zotlit/db";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";

import type { NoteCreationServices } from "./creation-handle.ts";
import { bindNoteCreation } from "./creation-handle.ts";
import { NoteFeature } from "./service.ts";

import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";

const ITEM = { indexedKey: "ABCD2345" } as Item;
const FILE = Object.assign(new TFile(), { path: "Literature/Paper.md" });

function handleOver(planCreations: NoteFeature["Service"]["planCreations"]) {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      unimplementedProfileDialogServices,
      Layer.mock(NoteFeature, {
        planCreations,
        createNote: () => Effect.succeed({ outcome: "created", file: FILE }),
      }),
      testNotifier().layer,
      Layer.mock(ZoteroPref, {
        current: Effect.succeed(
          stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
            dataDir: "",
          }),
        ),
      }),
    ),
  );
  const handle = bindNoteCreation(
    effectBridge(runtime),
    runtime.runSync(Effect.context<NoteCreationServices>()),
    {
      app: stubService<App>("App", {}),
      createProfile: vi.fn(),
      importProfile: vi.fn(),
    },
  );
  return { runtime, handle };
}

function settled(promise: Promise<unknown>) {
  return promise.then(
    (value) => ({ status: "fulfilled", value }),
    (reason: unknown) => ({ status: "rejected", reason }),
  );
}

it("answers null for a creation that unload interrupts, as for a cancelled one", async () => {
  const opened = Promise.withResolvers<void>();
  const { runtime, handle } = handleOver(() =>
    Effect.sync(() => opened.resolve()).pipe(Effect.andThen(Effect.never)),
  );

  const pending = settled(handle.createNoteInteractively(ITEM));
  await opened.promise;
  await runtime.dispose();

  expect(await pending).toEqual({ status: "fulfilled", value: null });
});
