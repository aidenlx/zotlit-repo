import type { InteractiveCreationPorts } from "#obsidian/note-feature/creation-view.ts";
import type { ImportedNotesChoice } from "#obsidian/note-feature/switch-choice.ts";
import type { ProfileDialogServices } from "#obsidian/profile/dialogs.ts";
import type { ProfilePick } from "#obsidian/profile/profile-picker.ts";
import type { Context } from "effect";
import { Effect } from "effect";
import type { App, TFile } from "obsidian";
import { ConfirmationModal } from "obsidian";

import { awaitModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import { normalizeFolderPath } from "@zotlit/obsidian-kit/ensure-folder.ts";
import { withOutcome, withProgress } from "@zotlit/obsidian-kit/notifier.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { exitOver, valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { dirname } from "@zotlit/plugin-kernel/vault-path.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  itemKeyFromFrontmatter,
  noteKeyFromFrontmatter,
} from "@zotlit/plugin-services/obsidian/note-index/service.ts";

import { settleProfilePick } from "#obsidian/note-feature/creation-view.ts";
import { NoteFeature } from "#obsidian/note-feature/service.ts";
import { importedNotesChoice } from "#obsidian/note-feature/switch-choice.ts";
import {
  noteOperationDiagnosticContent,
  renderFailureNotice,
} from "#obsidian/note-feature/update-single.ts";
import { openLiteratureNoteProfile } from "#obsidian/profile/profile-picker.ts";

const logged = withLogCategory("note-feature");

interface ProfileSwitchConsent {
  confirmed: boolean;
  move: boolean;
  importedNotes: boolean;
}

export const switchNoteProfileInteractively = Effect.fn(
  "switchNoteProfileInteractively",
)(function* (ports: InteractiveCreationPorts, file: TFile) {
  const noteFeature = yield* NoteFeature;
  const failed = (error: unknown) =>
    renderFailureNotice(m.notice_profile_switch_failed(), error, {
      app: ports.recoveryApp,
    });
  yield* Effect.gen(function* () {
    const cache = yield* (yield* MetadataCache).fileCache(file);
    const indexedKey =
      itemKeyFromFrontmatter(cache) ??
      noteKeyFromFrontmatter(cache) ??
      undefined;
    let [plan, styles] = yield* Effect.all(
      [noteFeature.prepareProfileSwitch(file), ports.installedStyles],
      { concurrency: "unbounded" },
    );
    const pick = yield* awaitModal<ProfilePick | undefined>((resolve) =>
      openLiteratureNoteProfile(
        ports.app,
        {
          previews: plan.profiles,
          preselected: plan.current.selector,
          current: plan.current.selector,
          styles,
        },
        resolve,
      ),
    );
    const { choice, created } = yield* settleProfilePick(ports, pick, {
      indexedKey,
      useForNote: true,
    });
    if (!choice || choice.id === plan.current.selector) {
      yield* Effect.logDebug("Profile switch dismissed without a change").pipe(
        Effect.annotateLogs({ path: file.path }),
        logged,
      );
      return;
    }
    if (created) plan = yield* noteFeature.prepareProfileSwitch(file);
    const target = plan.profiles.find(
      ({ selector }) => selector === choice.id,
    )!;
    const consent = yield* awaitProfileSwitchConsent(ports.app, {
      current: plan.current.label ?? m.settings_profile_default_name(),
      requested: choice.label,
      moveFolder:
        target.path === file.path
          ? undefined
          : target.path === undefined
            ? target.folder
            : dirname(target.path),
      importedNotes: importedNotesChoice(plan.importedNotes),
      imported: plan.imported,
    });
    if (!consent.confirmed) {
      yield* Effect.logDebug("Cancelled Literature Note Profile switch").pipe(
        Effect.annotateLogs({ path: file.path }),
        logged,
      );
      return;
    }
    yield* withProgress(
      noteFeature.switchNoteProfile(file, {
        profile: choice.id,
        move: consent.move,
        importedNotes: consent.importedNotes ? (plan.importedNotes ?? []) : [],
      }),
      {
        loading: m.notice_profile_switching(),
        success: (result) =>
          result.diagnostic
            ? noteOperationDiagnosticContent(ports, result.diagnostic)
            : m.notice_profile_switched({ label: choice.label }),
        error: failed,
      },
    ).pipe(recover(() => Effect.void, Effect.void));
  }).pipe(
    (work) => withOutcome(work, { success: () => undefined, error: failed }),
    Effect.annotateLogs({ path: file.path }),
    recover(() => Effect.void, Effect.void),
  );
});

export type SwitchProfileServices = ProfileDialogServices | MetadataCache;

export type SwitchProfileAction = (file: TFile) => Promise<void>;

export function bindSwitchProfile(
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit">,
  context: Context.Context<SwitchProfileServices>,
  ports: InteractiveCreationPorts,
): SwitchProfileAction {
  const runExit = exitOver(bridge, context);
  return async (file) =>
    valueOr(
      await runExit(switchNoteProfileInteractively(ports, file)),
      undefined,
    );
}

export function awaitProfileSwitchConsent(
  app: App,
  options: {
    current: string;
    requested: string;
    moveFolder?: string;
    importedNotes: ImportedNotesChoice;
    imported?: boolean;
  },
): Effect.Effect<ProfileSwitchConsent> {
  return awaitModal<ProfileSwitchConsent>((resolve) => {
    const modal = new ConfirmationModal(app);
    modal.contentEl.addClass("zt-root");
    let move = false;
    let importedNotes = false;
    modal.setTitle(m.modal_profile_switch_title({ label: options.requested }));
    const content = `${m.modal_profile_switch_desc(options)} ${options.imported ? m.modal_profile_switch_imported_effects() : m.modal_profile_switch_effects()}`;
    modal.setContent(
      !options.imported && options.importedNotes.kind === "unavailable"
        ? `${content}\n\n${m.modal_profile_switch_imported_unavailable()}`
        : content,
    );
    if (options.moveFolder !== undefined) {
      const folder = normalizeFolderPath(options.moveFolder);
      modal.addCheckbox(
        m.modal_profile_switch_move({
          folder: folder === "/" ? "/" : `${folder}/`,
        }),
        (checked) => {
          move = checked;
        },
      );
    }
    if (!options.imported && options.importedNotes.kind === "offer")
      modal.addCheckbox(
        m.modal_profile_switch_imported_notes({
          count: options.importedNotes.count,
        }),
        (checked) => {
          importedNotes = checked;
        },
      );
    modal.addButton((button) => {
      button
        .setButtonText(
          m.modal_profile_switch_confirm({ label: options.requested }),
        )
        .setCta()
        .onClick(() => resolve({ confirmed: true, move, importedNotes }));
    });
    modal.addCancelButton(m.modal_cancel());
    modal.setCloseCallback(() =>
      resolve({ confirmed: false, move: false, importedNotes: false }),
    );
    modal.open();
    return modal;
  });
}
