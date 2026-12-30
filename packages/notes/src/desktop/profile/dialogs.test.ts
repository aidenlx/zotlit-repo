import type { LiteratureNoteProfile } from "#obsidian/profile/service.ts";
// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer } from "effect";
import type { App } from "obsidian";
import { expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import {
  ButtonComponent,
  Modal,
  controlsOf,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LiteratureNoteTemplateError } from "@zotlit/templates/facade";

import { importProfileDialog } from "./dialogs.ts";

import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";
import { profileReader } from "#__fixtures__/profile/reader.ts";
import { NoteFeature } from "#obsidian/note-feature/service.ts";
import { addProfileDestination } from "#obsidian/profile/dialogs.ts";
import { ProfileDestinationModal } from "#obsidian/profile/profile-destination-modal.ts";
import { Profile, ProfileOperationError } from "#obsidian/profile/service.ts";
import { Template } from "#obsidian/template/service.ts";
import { TemplateWorkbenchLauncher } from "#obsidian/template/workbench-launcher.ts";

const BOOKS: LiteratureNoteProfile = {
  id: "Bk3Qn7XvT2Lp" as ProfileId,
  label: "Books",
  document: "zotlit-profile.books.md",
  path: "templates/zotlit-profile.books.md",
  bindings: {},
  match: { state: "absent", summary: "No match" },
};

const spy = <A extends Disposable>(acquire: () => A) =>
  Effect.acquireDisposable(Effect.sync(acquire));

const opening = Effect.gen(function* () {
  const shown = yield* Deferred.make<void>();
  const open = Reflect.get(Modal.prototype, "open");
  const opened = yield* spy(() =>
    vi.spyOn(Modal.prototype, "open").mockImplementation(function (
      this: Modal,
    ) {
      open.call(this);
      Deferred.doneUnsafe(shown, Effect.void);
    }),
  );
  return { opened, shown };
});

const addEnabled = Effect.gen(function* () {
  const enabled = yield* Deferred.make<void>();
  const setDisabled = Reflect.get(ButtonComponent.prototype, "setDisabled");
  yield* spy(() =>
    vi
      .spyOn(ButtonComponent.prototype, "setDisabled")
      .mockImplementation(function (this: ButtonComponent, disabled: boolean) {
        setDisabled.call(this, disabled);
        if (!disabled && this.text === m.settings_profile_add())
          Deferred.doneUnsafe(enabled, Effect.void);
        return this;
      }),
  );
  return enabled;
});

function footerButton(modal: Modal, label: string): ButtonComponent {
  const footer = modal.modalEl.querySelector<HTMLElement>(
    ".modal-button-container",
  )!;
  const button = controlsOf(footer).find(
    (control): control is ButtonComponent =>
      control instanceof ButtonComponent && control.text === label,
  );
  if (!button) throw new Error(`No ${label} button`);
  return button;
}

it.effect(
  "closes Add profile when its Scope ends during the save, and the started write finishes",
  () =>
    Effect.gen(function* () {
      const { shown } = yield* opening;
      const enabled = yield* addEnabled;
      const gate = yield* Deferred.make<void>();
      let written = false;
      const write = yield* Effect.forkChild(
        Deferred.await(gate).pipe(
          Effect.andThen(
            Effect.sync(() => {
              written = true;
              return BOOKS;
            }),
          ),
        ),
      );
      const started = yield* Deferred.make<void>();
      const reader = profileReader();
      const services = Layer.mergeAll(
        Layer.mock(Profile, {
          resolveProfile: () =>
            Effect.succeed(reader.resolveProfile("default")),
          prepareCreate: () =>
            Effect.succeed({
              profile: reader.resolveProfile("default")!,
              source: "",
              inherited: [],
              create: () =>
                Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Fiber.join(write)),
                ),
            }),
        }),
        Layer.mock(Template, {}),
        Layer.mock(NoteFeature, {}),
        Layer.mock(Vault, {}),
        Layer.mock(Workspace, {}),
        Layer.mock(TemplateWorkbenchLauncher, {}),
        Layer.succeed(
          PluginHost,
          stubService<PluginHost["Service"]>("PluginHost", {}),
        ),
        testNotifier().layer,
      );
      const pending = yield* addProfileDestination(
        stubService<App>("App", {}),
      ).pipe(
        Effect.provide(services),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(shown);
      const modal = Modal.instances.at(-1)!;
      expect(modal).toBeInstanceOf(ProfileDestinationModal);
      modal.onOpen();
      const add = footerButton(modal, m.settings_profile_add());
      yield* Deferred.await(enabled);
      add.click();
      yield* Deferred.await(started);
      yield* Fiber.interrupt(pending);
      expect(modal.isOpen).toBe(false);
      expect(written).toBe(false);
      yield* Deferred.succeed(gate, undefined);
      const writeResult = yield* Fiber.join(write);
      expect(writeResult).toBe(BOOKS);
      expect(written).toBe(true);
    }),
);

it.effect.each([
  [
    "the fault that the reader of the document found",
    ProfileOperationError.make({
      message: m.profile_import_invalid(),
      cause: new LiteratureNoteTemplateError(
        "invalid-manifest",
        "Invalid manifest: missing name",
        { recovery: "Add a name." },
      ),
    }),
    {
      title: m.profile_import_invalid(),
      lines: [
        m.settings_profile_document_invalid({
          error: "Invalid manifest: missing name",
        }),
      ],
    },
  ],
  [
    "only the message when it is the whole cause",
    ProfileOperationError.make({
      message: m.profile_import_default(),
      cause: new Error(m.profile_import_default()),
    }),
    m.profile_import_default(),
  ],
] as const)("shows %s when an import is refused", ([, refusal, message]) =>
  Effect.gen(function* () {
    yield* spy(() => {
      vi.stubGlobal("navigator", {
        clipboard: { readText: async () => "source" },
      });
      return { [Symbol.dispose]: () => void vi.unstubAllGlobals() };
    });
    const notifier = testNotifier();
    yield* importProfileDialog(stubService<App>("App", {}), {
      source: "clipboard",
    }).pipe(
      Effect.provide([
        unimplementedProfileDialogServices,
        Layer.mock(Profile, { prepareImport: () => Effect.fail(refusal) }),
        notifier.layer,
      ]),
    );
    expect(notifier.notices.map(({ messages }) => messages)).toEqual([
      [message],
    ]);
  }),
);
