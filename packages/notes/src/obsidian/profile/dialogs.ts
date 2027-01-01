import type { InteractiveCreationPorts } from "#obsidian/note-feature/creation-view.ts";
import type { TemplateDataServices } from "#obsidian/template/data.ts";
import type { FileSystem } from "effect";
import { Cause, Effect, Exit, FiberSet } from "effect";
import type { App } from "obsidian";

import type { NoteTemplateContext } from "@zotlit/db";
import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { awaitModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import type { ClosableModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import { portCall } from "@zotlit/obsidian-kit/legacy-port.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { NoticeMessage } from "@zotlit/obsidian-kit/notifier.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { ProfileSelector } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { LiteratureNoteTemplateError } from "@zotlit/templates/facade";

import type { ResolvedProfile } from "./bindings.ts";
import type {
  CreatedProfile,
  CreateProfileOptions,
  ProfileCreationData,
} from "./create-profile-modal.ts";
import { CreateProfileModal } from "./create-profile-modal.ts";
import type { ImportSource } from "./import-profile-modal.ts";
import {
  ImportProfileModal,
  ImportSourceModal,
} from "./import-profile-modal.ts";
import { ProfileDestinationModal } from "./profile-destination-modal.ts";
import type {
  LiteratureNoteProfile,
  PreparedProfileCreation,
  PreparedProfileImport,
  ProfileCreation,
  ProfileImport,
  ProfileShare,
} from "./service.ts";
import {
  Profile,
  ProfileDocumentMissingError,
  ProfileOperationError,
} from "./service.ts";
import type { ShareDestination } from "./share-profile-modal.ts";
import { ShareProfileModal } from "./share-profile-modal.ts";
import { ShareProfileSuggest } from "./share-profile-suggest.ts";

import { NoteFeature } from "#obsidian/note-feature/service.ts";
import {
  readFilenameContext,
  readNoteContext,
} from "#obsidian/template/data.ts";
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
  | FileSystem.FileSystem
  | HostFiles;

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

export type ProfileDialogHost = Pick<
  InteractiveCreationPorts,
  "app" | "installedStyles"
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

export const previewData = (selectedKey: string | undefined) =>
  Effect.gen(function* () {
    let indexedKey = selectedKey;
    if (!indexedKey) {
      const data = yield* readMigrationVerificationData({ annotation: false });
      if (!data) return null;
      ({ indexedKey } = data.note as NoteTemplateContext);
    }
    const [note, filename] = yield* Effect.all(
      [readNoteContext(indexedKey), readFilenameContext(indexedKey)],
      { concurrency: "unbounded" },
    );
    return note.kind === "data" && filename.kind === "data"
      ? { buildNote: note.buildContext, buildFilename: filename.buildContext }
      : null;
  }).pipe(
    recover(
      (cause) =>
        Effect.logWarning("Profile preview data is unavailable", cause).pipe(
          Effect.annotateLogs({ indexedKey: selectedKey }),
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
    note: data.buildNote(),
    filename: data.buildFilename(),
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

const readImportSource = Effect.fn("readImportSource")(function* (
  { app }: ProfileDialogHost,
  source: ImportSource | undefined,
) {
  const notifier = yield* Notifier;
  const files = yield* HostFiles;
  const read = (kind: ImportSource) =>
    (kind === "clipboard"
      ? portCall("read-clipboard", () => navigator.clipboard.readText())
      : Effect.flatMap(files.choose(".md,text/markdown"), (file) =>
          file
            ? portCall("read-profile-file", () => file.text())
            : Effect.succeed(null),
        )
    ).pipe(
      recover(
        (cause) =>
          Effect.logError("Failed to read Profile import source", cause).pipe(
            Effect.annotateLogs({ source: kind }),
            Effect.andThen(notifier.show(m.profile_import_read_failed())),
            Effect.asVoid,
          ),
        Effect.succeed(null),
      ),
    );
  const text = yield* source
    ? read(source)
    : runDialog<string | null>(
        (run) =>
          new ImportSourceModal(app, (kind) =>
            run(read(kind)).catch(() => null),
          ),
      );
  if (text === null) return undefined;
  if (!text.trim()) {
    yield* notifier.show(m.profile_import_empty());
    return undefined;
  }
  return text;
});

function importRefusalNotice({
  message,
  cause,
}: ProfileOperationError): NoticeMessage {
  const title = message || m.profile_import_invalid();
  return cause instanceof LiteratureNoteTemplateError
    ? {
        title,
        lines: [m.settings_profile_document_invalid({ error: cause.message })],
      }
    : title;
}

export const importProfileDialog = Effect.fn("importProfileDialog")(
  function* (
    host: ProfileDialogHost,
    options: { indexedKey?: string; source?: ImportSource } = {},
  ) {
    const notifier = yield* Notifier;
    const { app, installedStyles } = host;
    const source = yield* readImportSource(host, options.source);
    if (source === undefined) return undefined;
    const profile = yield* Profile;
    const plan = yield* profile
      .prepareImport(source, {})
      .pipe(
        Effect.catchTag("ProfileOperationError", (error) =>
          Effect.logDebug("Refused Profile import source", error).pipe(
            Effect.andThen(notifier.show(importRefusalNotice(error))),
            Effect.as(undefined),
          ),
        ),
      );
    if (!plan) return undefined;
    const [data, styles] =
      plan.kind === "replace"
        ? [null, []]
        : yield* Effect.all(
            [previewData(options.indexedKey), installedStyles],
            { concurrency: "unbounded" },
          );
    const base = yield* defaultProfile;
    const context = yield* Effect.context<never>();
    const runSync = Effect.runSyncWith(context);
    const importOn = (
      plan: ProfileImport,
      run: DialogRun,
    ): PreparedProfileImport => ({
      ...plan,
      previewSource: (preview) => runSync(plan.previewSource(preview)),
      import: (choice) => run(plan.import(choice)),
    });
    return yield* runDialog(
      (run) =>
        new ImportProfileModal(
          {
            app,
            base,
            prepareImport: (text, choice) =>
              run(
                profile
                  .prepareImport(text, choice)
                  .pipe(Effect.map((next) => importOn(next, run))),
              ),
            previewNote: data
              ? (draft, text) => run(previewNote(data, draft, text))
              : undefined,
          },
          { source, plan: importOn(plan, run), styles },
        ),
    );
  },
  (effect) =>
    Notifier.use((notifier) =>
      effect.pipe(
        recover(
          (cause) =>
            Effect.logError("Failed to open Profile import", cause).pipe(
              Effect.andThen(notifier.show(m.notice_profile_action_failed())),
              Effect.asVoid,
            ),
          Effect.undefined,
        ),
      ),
    ),
);

export const shareOutput = Effect.fn("shareOutput")(
  function* (
    { destination, source }: { destination: ShareDestination; source: string },
    plan: {
      readonly filename: string;
      readonly manifest: Pick<ProfileShare["manifest"], "id">;
    },
  ) {
    const notifier = yield* Notifier;
    if (destination === "clipboard") {
      yield* portCall("write-clipboard", () =>
        navigator.clipboard.writeText(source),
      );
      yield* notifier.show(m.profile_share_copied());
    } else {
      const outcome = yield* (yield* HostFiles).save({
        name: plan.filename,
        type: "text/markdown",
        bytes: new TextEncoder().encode(source),
      });
      if (outcome === null) return;
      if (outcome.kind === "saved")
        yield* notifier.show(
          m.profile_share_saved({ file: outcome.path.split(/[\\/]/).at(-1)! }),
        );
    }
    yield* Effect.logDebug("Shared Profile").pipe(
      Effect.annotateLogs({ id: plan.manifest.id }),
    );
  },
  (effect, { destination }) =>
    Notifier.use((notifier) =>
      effect.pipe(
        Effect.annotateLogs({ destination }),
        recover(
          (cause) =>
            Effect.logError("Failed to share Profile", cause).pipe(
              Effect.andThen(notifier.show(m.profile_share_failed())),
              Effect.asVoid,
            ),
          Effect.void,
        ),
      ),
    ),
);

export const shareProfile = Effect.fn("shareProfile")(function* (
  { app }: ProfileDialogHost,
  selector: ProfileSelector,
) {
  const plan = yield* (yield* Profile).prepareShare(selector);
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  yield* runDialog<void, Notifier | HostFiles>(
    (run) =>
      new ShareProfileModal(
        app,
        { ...plan, render: (options) => runSync(plan.render(options)) },
        (destination, source) =>
          run(shareOutput({ destination, source }, plan)),
      ),
  );
});

export const chooseAndShareProfile = Effect.fn("chooseAndShareProfile")(
  function* (host: ProfileDialogHost) {
    const profiles = yield* (yield* Profile).profiles;
    const selector = yield* awaitModal<ProfileSelector | undefined>(
      (settle) => {
        const picker = new ShareProfileSuggest(host.app, profiles, settle);
        picker.open();
        return picker;
      },
    );
    if (selector !== undefined) yield* shareProfile(host, selector);
  },
  (effect) =>
    Notifier.use((notifier) =>
      effect.pipe(
        recover(
          (cause) =>
            Effect.logError("Failed to open Profile sharing", cause).pipe(
              Effect.andThen(notifier.show(m.notice_profile_action_failed())),
              Effect.asVoid,
            ),
          Effect.void,
        ),
      ),
    ),
);

export const creationPorts = (
  host: ProfileDialogHost,
  { recoveryApp }: Pick<InteractiveCreationPorts, "recoveryApp">,
): InteractiveCreationPorts => ({
  app: host.app,
  installedStyles: host.installedStyles,
  recoveryApp,
  createProfile: (options) => createProfileDialog(host, options),
  importProfile: (options) => importProfileDialog(host, options),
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
