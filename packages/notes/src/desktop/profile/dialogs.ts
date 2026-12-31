import type { InteractiveCreationPorts } from "#obsidian/note-feature/creation-view.ts";
import type { DialogRun } from "#obsidian/profile/dialogs.ts";
import type {
  PreparedProfileImport,
  ProfileImport,
  ProfileShare,
} from "#obsidian/profile/service.ts";
import type { ProfileOperationError } from "#obsidian/profile/service.ts";
import type { ShareDestination } from "#obsidian/profile/share-profile-modal.ts";
import { Effect, FileSystem } from "effect";
import { basename } from "node:path";
import type { App } from "obsidian";

import { requireDialog } from "@zotlit/obsidian-desktop/require.ts";
import { awaitModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import { portCall } from "@zotlit/obsidian-kit/legacy-port.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { NoticeMessage } from "@zotlit/obsidian-kit/notifier.ts";
import type { ProfileSelector } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LiteratureNoteTemplateError } from "@zotlit/templates/facade";

import type { ImportSource } from "./import-profile-modal.ts";
import {
  ImportProfileModal,
  ImportSourceModal,
} from "./import-profile-modal.ts";
import { installedStyles } from "./installed-styles.ts";

import {
  createProfileDialog,
  defaultProfile,
  previewData,
  previewNote,
  runDialog,
} from "#obsidian/profile/dialogs.ts";
import { Profile } from "#obsidian/profile/service.ts";
import { ShareProfileModal } from "#obsidian/profile/share-profile-modal.ts";

const readImportSource = Effect.fn("readImportSource")(function* (
  app: App,
  source: ImportSource | undefined,
) {
  const notifier = yield* Notifier;
  const kind =
    source ??
    (yield* awaitModal<ImportSource | undefined>((settle) => {
      const picker = new ImportSourceModal(app);
      void picker.result.then(settle);
      picker.open();
      return picker;
    }));
  if (kind === undefined) return undefined;
  const text = yield* (
    kind === "clipboard"
      ? portCall("read-clipboard", () => navigator.clipboard.readText())
      : readProfileFile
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
  if (text === null) return undefined;
  if (!text.trim()) {
    yield* notifier.show(m.profile_import_empty());
    return undefined;
  }
  return text;
});

const readProfileFile = Effect.gen(function* () {
  const selection = yield* portCall("choose-profile-file", () =>
    requireDialog().showOpenDialog({
      title: m.profile_import_file(),
      properties: ["openFile"],
      filters: [{ name: "Markdown", extensions: ["md"] }],
    }),
  );
  const path = selection.canceled ? undefined : selection.filePaths[0];
  if (!path) return null;
  return yield* (yield* FileSystem.FileSystem).readFileString(path);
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
    app: App,
    options: { indexedKey?: string; source?: ImportSource } = {},
  ) {
    const notifier = yield* Notifier;
    const source = yield* readImportSource(app, options.source);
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

const shareOutput = Effect.fn("shareOutput")(
  function* (
    destination: ShareDestination,
    source: string,
    plan: Pick<ProfileShare, "filename" | "manifest">,
  ) {
    const notifier = yield* Notifier;
    if (destination === "clipboard") {
      yield* portCall("write-clipboard", () =>
        navigator.clipboard.writeText(source),
      );
      yield* notifier.show(m.profile_share_copied());
    } else {
      const selection = yield* portCall("choose-share-file", () =>
        requireDialog().showSaveDialog({
          title: m.profile_share_save(),
          defaultPath: plan.filename,
          filters: [{ name: "Markdown", extensions: ["md"] }],
        }),
      );
      const path = selection.canceled ? undefined : selection.filePath;
      if (!path) return;
      yield* (yield* FileSystem.FileSystem).writeFileString(path, source);
      yield* notifier.show(m.profile_share_saved({ file: basename(path) }));
    }
    yield* Effect.logDebug("Shared Profile").pipe(
      Effect.annotateLogs({ id: plan.manifest.id }),
    );
  },
  (effect, destination) =>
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
  app: App,
  selector: ProfileSelector,
) {
  const plan = yield* (yield* Profile).prepareShare(selector);
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  yield* runDialog<void, Notifier | FileSystem.FileSystem>(
    (run) =>
      new ShareProfileModal(
        app,
        { ...plan, render: (options) => runSync(plan.render(options)) },
        (destination, source) => run(shareOutput(destination, source, plan)),
      ),
  );
});

export function interactiveCreation(app: App): InteractiveCreationPorts {
  return {
    app,
    installedStyles,
    createProfile: (options) =>
      createProfileDialog({ app, installedStyles }, options),
    importProfile: (options) => importProfileDialog(app, options),
    recoveryApp: app,
  };
}
