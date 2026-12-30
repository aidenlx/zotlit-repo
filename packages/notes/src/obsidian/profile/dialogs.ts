import type { InteractiveCreationPorts } from "#obsidian/note-feature/creation-view.ts";
import type { TemplateDataServices } from "#obsidian/template/data.ts";
import type { FileSystem } from "effect";
import { Cause, Effect, Exit, FiberSet } from "effect";
import type { App } from "obsidian";

import type { NoteTemplateContext } from "@zotlit/db";
import { awaitModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import type { ClosableModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";

import type { ResolvedProfile } from "./bindings.ts";
import type {
  CreatedProfile,
  CreateProfileOptions,
  ProfileCreationData,
} from "./create-profile-modal.ts";
import { CreateProfileModal } from "./create-profile-modal.ts";
import { ProfileDestinationModal } from "./profile-destination-modal.ts";
import type {
  LiteratureNoteProfile,
  PreparedProfileCreation,
  ProfileCreation,
} from "./service.ts";
import {
  Profile,
  ProfileDocumentMissingError,
  ProfileOperationError,
} from "./service.ts";

import { NoteFeature } from "#obsidian/note-feature/service.ts";
import { readTemplateData } from "#obsidian/template/data.ts";
import { readMigrationVerificationData } from "#obsidian/template/migration-data.ts";
import { Template } from "#obsidian/template/service.ts";
import { TemplateWorkbenchLauncher } from "#obsidian/template/workbench-launcher.ts";

export type ProfileDialogServices =
  | Profile
  | Template
  | NoteFeature
  | Notifier
  | Vault
  | ZoteroPref
  | TemplateDataServices
  | LibraryScope
  | FileSystem.FileSystem;

export type CreateProfileDialog = (
  options?: CreateProfileOptions,
) => Effect.Effect<
  CreatedProfile | undefined,
  Effect.Error<ReturnType<typeof createProfileDialog>>,
  ProfileDialogServices
>;

export type ImportProfileDialog = (options?: {
  indexedKey?: string;
}) => Effect.Effect<
  LiteratureNoteProfile | undefined,
  never,
  ProfileDialogServices
>;

type DialogServices = Profile | Template | NoteFeature;

export type DialogRun<R = DialogServices> = <A, E>(
  effect: Effect.Effect<A, E, R>,
) => Promise<A>;

interface DialogModal<A> extends ClosableModal {
  open(): void;
  readonly result: Promise<A>;
  teardown?(): void;
}

export function runDialog<A, R = DialogServices>(
  open: (run: DialogRun<R>) => DialogModal<A>,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fiberSet = yield* FiberSet.make();
      const runFork = yield* FiberSet.runtime(fiberSet)<R>();
      let answered = false;
      const run: DialogRun<R> = (effect) =>
        new Promise((resolve, reject) =>
          runFork(effect).addObserver((exit) => {
            if (Exit.isSuccess(exit)) resolve(exit.value);
            else if (!Cause.hasInterruptsOnly(exit.cause)) {
              const failure = Cause.squash(exit.cause);
              reject(
                failure instanceof Error
                  ? failure
                  : new Error(String(failure), { cause: failure }),
              );
            } else if (answered) reject(UserCancelled.make());
            else reject(new AbortError());
          }),
        );
      const answer = yield* awaitModal<A>((settle) => {
        const modal = open(run);
        void modal.result.then(settle);
        modal.open();
        return {
          close: () => (modal.teardown ? modal.teardown() : modal.close()),
        };
      });
      answered = true;
      return answer;
    }),
  );
}

export const defaultProfile = Effect.gen(function* () {
  const base = yield* (yield* Profile).resolveProfile("default");
  if (!base)
    return yield* ProfileOperationError.make({
      message: m.notice_profile_action_failed(),
      cause: undefined,
    });
  return base;
});

export const previewData = (indexedKey: string | undefined) =>
  Effect.gen(function* () {
    if (!indexedKey) {
      const data = yield* readMigrationVerificationData({ annotation: false });
      return data
        ? { note: data.note as NoteTemplateContext, filename: data.filename }
        : null;
    }
    const [note, filename] = yield* Effect.all(
      [
        readTemplateData(indexedKey, "note"),
        readTemplateData(indexedKey, "filename"),
      ],
      { concurrency: "unbounded" },
    );
    return note.kind === "data" && filename.kind === "data"
      ? { note: note.data as NoteTemplateContext, filename: filename.data }
      : null;
  }).pipe(
    recover(
      (cause) =>
        Effect.logWarning("Profile preview data is unavailable", cause).pipe(
          Effect.annotateLogs({ indexedKey }),
        ),
      Effect.succeed<ProfileCreationData | null>(null),
    ),
  );

export const previewNote = Effect.fn("previewNote")(function* (
  data: ProfileCreationData,
  profile: ResolvedProfile,
  source: string,
) {
  const document = yield* (yield* Template).prepareLiteratureNoteTemplateSource(
    source,
  );
  return yield* (yield* NoteFeature).prepareProfileNote({
    profile,
    document,
    ...data,
  });
});

const creationOn = (
  plan: ProfileCreation,
  run: DialogRun,
): PreparedProfileCreation => ({ ...plan, create: () => run(plan.create()) });

export const createProfileDialog = Effect.fn("createProfileDialog")(function* (
  {
    app,
    installedStyles,
  }: Pick<InteractiveCreationPorts, "app" | "installedStyles">,
  options: CreateProfileOptions = {},
) {
  const profile = yield* Profile;
  const [data, styles, base, profiles] = yield* Effect.all(
    [
      previewData(options.indexedKey),
      installedStyles,
      defaultProfile,
      profile.profiles,
    ],
    { concurrency: "unbounded" },
  );
  const created = yield* runDialog<CreatedProfile | undefined>(
    (run) =>
      new CreateProfileModal(
        {
          app,
          base,
          profiles,
          prepareCreate: (create) =>
            run(
              profile
                .prepareCreate(create)
                .pipe(Effect.map((plan) => creationOn(plan, run))),
            ),
          previewNote: data
            ? (draft, source) => run(previewNote(data, draft, source))
            : undefined,
        },
        { ...options, styles },
      ),
  );
  if (created && !options.useForNote)
    yield* (yield* Notifier).show(
      m.notice_profile_created({ label: created.profile.label }),
    );
  return created;
});

export const addProfileDestination = Effect.fn("addProfileDestination")(
  function* (app: App) {
    const profile = yield* Profile;
    const base = yield* defaultProfile;
    const created = yield* runDialog(
      (run) =>
        new ProfileDestinationModal({
          app,
          defaultFolder: base.bindings["note.literature-folder"],
          prepareCreate: (create) =>
            run(
              profile
                .prepareCreate(create)
                .pipe(Effect.map((plan) => creationOn(plan, run))),
            ),
        }),
    );
    if (!created) return;
    yield* (yield* PluginHost).closeSettings;
    const file = yield* (yield* Vault).getFileByPath(created.path);
    if (!file)
      return yield* ProfileDocumentMissingError.make({
        profileId: created.id,
        message: m.notice_profile_action_failed(),
      });
    yield* (yield* TemplateWorkbenchLauncher).open(file, { tab: "name" });
    yield* (yield* Notifier).show(
      m.notice_profile_created({ label: created.label }),
    );
  },
);
