// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer } from "effect";
import type { App } from "obsidian";
import { ButtonComponent, ConfirmationModal } from "obsidian";
import { TFile } from "obsidian";
import { expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { awaitModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";

import {
  awaitProfileSwitchConsent,
  switchNoteProfileInteractively,
} from "./index.ts";
import type { UpdateResult } from "./operations.ts";
import { NoteFeature } from "./service.ts";

import { interruptedWithin } from "#__fixtures__/note-feature/interrupt.ts";
import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";
import { profilePicker } from "#__fixtures__/profile/picker.ts";

const picker = profilePicker();

function observeDialog() {
  using stack = new DisposableStack();
  const shown = Deferred.makeUnsafe<void>();
  const observed = {
    title: stack.use(vi.spyOn(ConfirmationModal.prototype, "setTitle")),
    content: stack.use(vi.spyOn(ConfirmationModal.prototype, "setContent")),
    checkbox: stack.use(vi.spyOn(ConfirmationModal.prototype, "addCheckbox")),
    action: stack.use(vi.spyOn(ButtonComponent.prototype, "setButtonText")),
    click: stack.use(vi.spyOn(ButtonComponent.prototype, "onClick")),
    opened: stack.use(
      vi.spyOn(ConfirmationModal.prototype, "open").mockImplementation(() => {
        Deferred.doneUnsafe(shown, Exit.void);
      }),
    ),
    closed: stack.use(vi.spyOn(ConfirmationModal.prototype, "close")),
  };
  const resources = stack.move();
  return {
    ...observed,
    shown,
    [Symbol.dispose]() {
      resources.dispose();
    },
  };
}

const consentFor = (options: Parameters<typeof awaitProfileSwitchConsent>[1]) =>
  awaitProfileSwitchConsent(stubService<App>("App", {}), options).pipe(
    Effect.forkDetach({ startImmediately: true }),
  );

it.effect(
  "shows next-update consequences, real Imported Note count and both unchecked opt-ins",
  () =>
    Effect.gen(function* () {
      using dialog = observeDialog();
      const decision = yield* consentFor({
        current: "Books",
        requested: "Papers",
        moveFolder: "Papers",
        importedCount: 3,
      });
      expect(dialog.content).toHaveBeenCalledWith(
        `${m.modal_profile_switch_desc({ current: "Books", requested: "Papers" })} ${m.modal_profile_switch_effects()}`,
      );
      expect(dialog.checkbox.mock.calls.map(([label]) => label)).toEqual([
        m.modal_profile_switch_move({ folder: "Papers/" }),
        m.modal_profile_switch_imported_notes({ count: 3 }),
      ]);
      expect(dialog.action).toHaveBeenCalledWith(
        m.modal_profile_switch_confirm({ label: "Papers" }),
      );
      dialog.click.mock.calls[0]![0]({} as MouseEvent);
      const decisionResult = yield* Fiber.join(decision);
      expect(decisionResult).toEqual({
        confirmed: true,
        move: false,
        importedNotes: false,
      });
    }),
);

it.effect(
  "omits the move checkbox for the same folder and cancels without consent",
  () =>
    Effect.gen(function* () {
      using dialog = observeDialog();
      const decision = yield* consentFor({
        current: "Books",
        requested: "Papers",
        importedCount: 0,
      });
      expect(dialog.checkbox.mock.calls.map(([label]) => label)).toEqual([
        m.modal_profile_switch_imported_notes({ count: 0 }),
      ]);
      (dialog.opened.mock.instances[0] as ConfirmationModal).close();
      const decisionResult = yield* Fiber.join(decision);
      expect(decisionResult).toEqual({
        confirmed: false,
        move: false,
        importedNotes: false,
      });
    }),
);

it.effect(
  "states next-reimport consequences for Imported Note recovery without a family checkbox",
  () =>
    Effect.gen(function* () {
      using dialog = observeDialog();
      const decision = yield* consentFor({
        current: "Missing",
        requested: "Papers",
        importedCount: 0,
        imported: true,
      });
      expect(dialog.content).toHaveBeenCalledWith(
        `${m.modal_profile_switch_desc({ current: "Missing", requested: "Papers" })} ${m.modal_profile_switch_imported_effects()}`,
      );
      expect(dialog.checkbox).not.toHaveBeenCalled();
      (dialog.opened.mock.instances[0] as ConfirmationModal).close();
      const decisionResult = yield* Fiber.join(decision);
      expect(decisionResult).toMatchObject({ confirmed: false });
    }),
);

it.effect(
  "states the unavailable Imported Note lookup and offers only the Literature Note switch",
  () =>
    Effect.gen(function* () {
      using dialog = observeDialog();
      const decision = yield* consentFor({
        current: "Missing",
        requested: "Default",
        importedCount: null,
      });
      expect(dialog.content).toHaveBeenCalledWith(
        `${m.modal_profile_switch_desc({ current: "Missing", requested: "Default" })} ${m.modal_profile_switch_effects()}\n\n${m.modal_profile_switch_imported_unavailable()}`,
      );
      expect(dialog.checkbox).not.toHaveBeenCalled();
      dialog.click.mock.calls[0]![0]({} as MouseEvent);
      const decisionResult = yield* Fiber.join(decision);
      expect(decisionResult).toEqual({
        confirmed: true,
        move: false,
        importedNotes: false,
      });
    }),
);

it.effect("closes the consent dialog when the switch is interrupted", () =>
  Effect.gen(function* () {
    using dialog = observeDialog();
    const decision = yield* consentFor({
      current: "Books",
      requested: "Papers",
      importedCount: 0,
    });
    const interruptedWithinResult = yield* interruptedWithin(decision);
    expect(interruptedWithinResult).toBe(true);
    expect(dialog.closed).toHaveBeenCalledOnce();
  }),
);

const CURRENT = "Bk3Qn7XvT2Lp" as ProfileId;
const REQUESTED = "Rz9Wm4YfH6Kd" as ProfileId;
const PROFILES = [
  {
    selector: CURRENT,
    label: "Books",
    folder: "Books",
    citationStyle: null,
    document: undefined,
    path: "Books/2024/My title.md",
  },
  {
    selector: REQUESTED,
    label: "Papers",
    folder: "Papers",
    citationStyle: null,
    document: undefined,
    path: "Papers/2024/My title.md",
  },
];
const SWITCHED: UpdateResult = { bodyUpdated: false, duplicateRegionCount: 0 };

function switching(
  imported: TFile,
  switchNoteProfile: NoteFeature["Service"]["switchNoteProfile"],
) {
  return {
    layer: Layer.mergeAll(
      unimplementedProfileDialogServices,
      Layer.mock(NoteFeature, {
        prepareProfileSwitch: () =>
          Effect.succeed({
            imported: false,
            current: { selector: CURRENT, label: "Books" },
            profiles: PROFILES,
            importedNotes: [imported],
          }),
        switchNoteProfile,
      }),
      testNotifier().layer,
      Layer.mock(ZoteroPref, {
        current: Effect.succeed(
          stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
            dataDir: "",
          }),
        ),
      }),
      Layer.mock(MetadataCache, {
        fileCache: () =>
          Effect.succeed({ frontmatter: { "zotero-key": "ABCD2345" } }),
      }),
    ),
  };
}

const PORTS = {
  app: stubService<App>("App", {
    keymap: stubService<App["keymap"]>("Keymap", {
      pushScope: vi.fn(),
      popScope: vi.fn(),
    }),
  }),
  createProfile: () => Effect.undefined,
  importProfile: () => Effect.undefined,
};

it.effect(
  "marks the current Profile, names the destination folder, and applies the single dialog's move and Imported Note consent",
  () =>
    Effect.gen(function* () {
      using dialog = observeDialog();
      const file = noteAt("Books/2024/My title.md");
      const imported = noteAt("Imported/Child.md");
      const switchProfile = vi.fn<NoteFeature["Service"]["switchNoteProfile"]>(
        () => Effect.succeed(SWITCHED),
      );
      const harness = switching(imported, switchProfile);
      picker.answers({ id: REQUESTED });
      const task = yield* switchNoteProfileInteractively(PORTS, file).pipe(
        Effect.provide(harness.layer),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(dialog.shown);
      expect(dialog.opened).toHaveBeenCalledOnce();
      expect(picker.shown).toMatchObject([
        [
          { id: CURRENT, label: "Books", current: true, preselected: true },
          {
            id: REQUESTED,
            label: "Papers",
            path: "Papers/2024/My title.md",
            current: false,
            preselected: false,
          },
          { action: "new" },
        ],
      ]);
      expect(dialog.checkbox.mock.calls[0]![0]).toBe(
        m.modal_profile_switch_move({ folder: "Papers/2024/" }),
      );
      expect(switchProfile).not.toHaveBeenCalled();
      for (const [, change] of dialog.checkbox.mock.calls) change(true);
      dialog.click.mock.calls[0]![0]({} as MouseEvent);
      yield* Fiber.join(task);
      expect(switchProfile).toHaveBeenCalledWith(file, {
        profile: REQUESTED,
        move: true,
        importedNotes: [imported],
      });
    }),
);

it.effect(
  "lets a switch that has started finish before an interrupt ends the flow",
  () =>
    Effect.gen(function* () {
      using dialog = observeDialog();
      const started = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      let finished = false;
      const harness = switching(noteAt("Imported/Child.md"), () =>
        Effect.uninterruptible(
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.andThen(
              Effect.sync(() => {
                finished = true;
              }),
            ),
            Effect.as(SWITCHED),
          ),
        ),
      );
      picker.answers({ id: REQUESTED });
      const task = yield* switchNoteProfileInteractively(
        PORTS,
        noteAt("Books/2024/My title.md"),
      ).pipe(
        Effect.provide(harness.layer),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(dialog.shown);
      expect(dialog.opened).toHaveBeenCalledOnce();
      dialog.click.mock.calls[0]![0]({} as MouseEvent);
      yield* Deferred.await(started);

      const interrupting = yield* Fiber.interrupt(task).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      expect(finished).toBe(false);
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(interrupting);
      expect(finished).toBe(true);
    }),
);

it.effect.each(["new", "import"] as const)(
  "closes the %s Profile dialog the picker opened when the switch is interrupted",
  (action) =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();
      const close = vi.fn();
      const dialog = awaitModal<undefined>(() => {
        Deferred.doneUnsafe(opened, Effect.void);
        return { close };
      });
      const switchNoteProfile = vi.fn<
        NoteFeature["Service"]["switchNoteProfile"]
      >(() => Effect.succeed(SWITCHED));
      const harness = switching(noteAt("Imported/Child.md"), switchNoteProfile);
      picker.answers({ action });
      const task = yield* switchNoteProfileInteractively(
        { ...PORTS, createProfile: () => dialog, importProfile: () => dialog },
        noteAt("Books/2024/My title.md"),
      ).pipe(
        Effect.provide(harness.layer),
        Effect.forkDetach({ startImmediately: true }),
      );
      yield* Deferred.await(opened);
      const interruptedWithinResult = yield* interruptedWithin(task);
      expect(interruptedWithinResult).toBe(true);
      expect(close).toHaveBeenCalledOnce();
      expect(switchNoteProfile).not.toHaveBeenCalled();
    }),
);

function noteAt(path: string): TFile {
  const file = new TFile();
  file.path = path;
  return file;
}
