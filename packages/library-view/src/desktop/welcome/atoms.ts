import { Cause, Effect, Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";

import { TemplateMigration } from "@zotlit/notes/desktop/template/migration.ts";
import { updateDefaultLiteratureNoteProfileBindings } from "@zotlit/notes/obsidian/profile/settings.ts";
import { requireDialog } from "@zotlit/obsidian-desktop/require.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { SettingsPatch } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { templateMigrationNotice } from "./migration-notice.ts";

import { Release } from "#obsidian/release/service.ts";

class DataDirDialogFailed extends Schema.TaggedError<
  DataDirDialogFailed,
  { readonly brand: unique symbol }
>()("DataDirDialogFailed", {
  cause: Schema.Defect(),
}) {}

export const keepWelcomeCommand = viewRuntime.fn(
  (patch: SettingsPatch) =>
    Effect.gen(function* () {
      const settings = yield* PluginSettings;
      yield* settings.update(patch);
      yield* settings.flush;
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (error) =>
          Effect.logWarning(
            "The Welcome View banner could not keep its state",
            {
              error,
            },
          ),
      ),
      withLogCategory("welcome", "banner"),
    ),
  { concurrent: true },
);

export const dismissWelcomeCommand = viewRuntime.fn(
  () =>
    Effect.gen(function* () {
      const release = yield* Release;
      yield* Effect.gen(function* () {
        yield* release.acknowledgeMigration;
        yield* release.acknowledgeUpdate;
      }).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (error) =>
            Effect.logWarning(
              "The Welcome View banner could not acknowledge the release",
              { error },
            ),
        ),
      );
      const settings = yield* PluginSettings;
      yield* settings.update({
        "welcome.dismissed": true,
        "welcome.requested": false,
        "welcome.steps-shown": false,
      });
      yield* settings.flush;
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (error) =>
          Effect.logWarning(
            "The Welcome View banner could not keep its state",
            {
              error,
            },
          ),
      ),
      withLogCategory("welcome", "banner"),
    ),
  { concurrent: true },
);

export const openReleaseNoteCommand = viewRuntime.fn(() =>
  Effect.gen(function* () {
    const release = yield* Release;
    yield* Effect.all([release.openReleaseNote, release.acknowledgeUpdate], {
      concurrency: "unbounded",
    });
  }),
);

export const makeConversionCommand = () =>
  Atom.setIdleTTL(
    viewRuntime.fn((request: { readonly retry: boolean }) =>
      Effect.gen(function* () {
        const migration = yield* TemplateMigration;
        const result = yield* request.retry
          ? migration.retryCleanup
          : migration.convert;
        yield* Notifier.use((notifier) =>
          notifier.show(templateMigrationNotice(result)),
        );
        return { retry: request.retry, result };
      }).pipe(
        Effect.tapCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (error) =>
            Effect.logWarning(
              "The Welcome View banner could not convert the templates",
              { error },
            ),
        ),
        withLogCategory("welcome", "banner"),
      ),
    ),
    0,
  );

export const setFolderCommand = viewRuntime.fn((path: string) =>
  PluginSettings.use((settings) =>
    updateDefaultLiteratureNoteProfileBindings(settings, {
      "note.literature-folder": path,
    }),
  ),
);

export const locateZotero = Effect.gen(function* () {
  const pref = yield* ZoteroPref;
  const current = yield* pref.current;
  const dialogChoice = yield* Effect.tryPromise({
    try: () =>
      requireDialog().showOpenDialog({
        title: m.settings_db_data_dir_dialog_title(),
        defaultPath: current.dataDir,
        properties: ["openDirectory"],
      }),
    catch: (cause) => DataDirDialogFailed.make({ cause }),
  });
  if (!dialogChoice.canceled && dialogChoice.filePaths.length > 0)
    yield* pref.setDataDir(dialogChoice.filePaths[0]!);
}).pipe(
  recover(
    (error) =>
      Effect.logError("Failed to open Zotero data directory dialog", {
        error,
      }),
    Effect.void,
  ),
  withLogCategory("views", "welcome"),
);

export const locateZoteroCommand = viewRuntime.fn(() => locateZotero);
