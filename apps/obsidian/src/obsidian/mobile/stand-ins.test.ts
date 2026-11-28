import { expect, it } from "@effect/vitest";
import type { Context } from "effect";
import { Effect, Layer, Option, Stream } from "effect";
import type { TFile } from "obsidian";

import { CitekeyNoteActions } from "@zotlit/citations/obsidian/citekey-editor/note-actions.ts";
import type { Item } from "@zotlit/db";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";

import { mobileStandIns } from "./stand-ins.ts";

const layerOf = <I>(
  tag: Context.Key<I, unknown>,
): Layer.Layer<I, never, Notifier> => {
  const group = mobileStandIns.find(({ provides }) => provides.includes(tag));
  if (!group) throw new Error(`No stand-in provides ${tag.key}`);
  return group.layer as Layer.Layer<I, never, Notifier>;
};

it("names each stand-in group once", () => {
  const names = mobileStandIns.map(({ name }) => name);
  expect(new Set(names).size).toBe(names.length);
});

it.effect("gives no vault folder on disk", () =>
  Effect.gen(function* () {
    expect(Option.isNone(yield* VaultDiskOption)).toBe(true);
  }).pipe(
    Effect.provide(
      layerOf(VaultDiskOption).pipe(Layer.provide(testNotifier().layer)),
    ),
  ),
);

it.effect(
  "gives a ready Zotero preference snapshot without a local Zotero",
  () =>
    Effect.gen(function* () {
      const pref = yield* ZoteroPref;
      const current = yield* pref.current;
      expect(current).toMatchObject({
        state: "ready",
        httpPort: null,
        dataDir: "",
        databasePath: "",
      });
      const [first] = yield* Stream.runCollect(Stream.take(pref.changes, 1));
      expect(first).toBe(current);
      expect(yield* pref.companionInstalled).toBe(false);
      expect(yield* Effect.flip(pref.profilesRoot)).toMatchObject({
        reason: { _tag: "NotFound" },
      });
    }).pipe(
      Effect.provide(
        layerOf(ZoteroPref).pipe(Layer.provide(testNotifier().layer)),
      ),
    ),
);

it.effect("reports the local server as unavailable", () =>
  Effect.gen(function* () {
    const server = yield* LocalServer;
    expect(yield* server.available).toBe(false);
    expect(yield* server.effectivePort).toBeNull();
    const [available] = yield* Stream.runCollect(
      Stream.take(server.availableChanges, 1),
    );
    expect(available).toBe(false);
  }).pipe(
    Effect.provide(
      layerOf(LocalServer).pipe(Layer.provide(testNotifier().layer)),
    ),
  ),
);

it.effect("tells the user that the library view needs the desktop app", () => {
  const notifier = testNotifier();
  return Effect.gen(function* () {
    yield* (yield* ShowInLibrary).show("1:ABCD1234");
    expect(notifier.notices.map(({ messages }) => messages[0])).toEqual([
      m.notice_library_view_desktop_only(),
    ]);
  }).pipe(
    Effect.provide(layerOf(ShowInLibrary).pipe(Layer.provide(notifier.layer))),
  );
});

it.effect(
  "opens an existing note and tells the user that creation needs the desktop app",
  () => {
    const notifier = testNotifier();
    return Effect.gen(function* () {
      const actions = yield* CitekeyNoteActions;
      const note = stubService<TFile>("TFile", { path: "Note.md" });
      expect(actions.pickExisting([note])).toBe(note);
      expect(yield* actions.create(stubService<Item>("Item", {}))).toBeNull();
      expect(notifier.notices.map(({ messages }) => messages[0])).toEqual([
        m.notice_note_creation_desktop_only(),
      ]);
    }).pipe(
      Effect.provide(
        layerOf(CitekeyNoteActions).pipe(Layer.provide(notifier.layer)),
      ),
    );
  },
);
