import type { PdfTextSyncState } from "#obsidian/pdf-text/cloud-sync.ts";
import { Effect } from "effect";
import type { Setting, SettingGroupItem } from "obsidian";

import type { CloudTextProblem } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { fileSourceActive } from "@zotlit/plugin-services/obsidian/library-source/settings-rows.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { paintEach } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";

import { PdfTextSync } from "#obsidian/pdf-text/cloud-sync.ts";

const SYNC_PDF_TEXT_ROW = "settings_search_sync_pdf_text";

const currentState = PdfTextSync.use((sync) => sync.state);
const signedIn = PdfTextSync.use((sync) => sync.signedIn);

export function pdfTextSyncRow(
  ctx: SettingTabContext,
): SettingGroupItem<SettingsKey> {
  const canTurnOff = () => isOn(ctx.tab.sync(currentState));
  return {
    id: SYNC_PDF_TEXT_ROW,
    name: m.settings_search_sync_pdf_text_name(),
    desc: m.settings_search_sync_pdf_text_desc(),
    visible: () =>
      ctx.tab.sync(signedIn) && (fileSourceActive(ctx) || canTurnOff()),
    render: (setting) => renderPdfTextSync(setting, ctx),
  };
}

const isOn = ({ _tag }: PdfTextSyncState): boolean => _tag !== "Off";

function renderPdfTextSync(
  setting: Setting,
  ctx: SettingTabContext,
): () => void {
  const statusEl = createDiv({ attr: { role: "status" } });
  const desc = createFragment();
  desc.append(m.settings_search_sync_pdf_text_desc(), statusEl);
  setting.setDesc(desc);
  let stop = () => {};
  setting.addToggle((toggle) => {
    toggle.setValue(isOn(ctx.tab.sync(currentState))).onChange((value) => {
      const state = ctx.tab.sync(currentState);
      // `setValue` calls this too.
      if (value === isOn(state)) return;
      const change = value
        ? PdfTextSync.use((sync) => sync.turnOn)
        : Effect.flatMap(confirmedOff(state, ctx), (confirmed) =>
            confirmed
              ? PdfTextSync.use((sync) => sync.turnOffAndDeleteTexts)
              : Effect.void,
          );
      void ctx.tab.run(
        Effect.ensuring(
          change,
          Effect.map(currentState, (now) => toggle.setValue(isOn(now))),
        ),
        m.settings_failed_save(),
      );
    });
    stop = ctx.tab.mount(
      Effect.gen(function* () {
        const { changes } = yield* PdfTextSync;
        yield* paintEach(changes, (state) => {
          statusEl.setText(syncSentences(state).join(" "));
          statusEl.toggleClass(
            "mod-warning",
            state._tag === "Failed" || state._tag === "PurgeFailed",
          );
          toggle.setValue(isOn(state)).setDisabled(state._tag === "Purging");
        });
      }),
    );
  });
  return () => stop();
}

const confirmedOff = (state: PdfTextSyncState, ctx: SettingTabContext) =>
  state._tag === "PurgeFailed"
    ? Effect.succeed(true)
    : awaitConfirm(
        {
          title: m.modal_delete_cloud_pdf_text_title(),
          content: m.modal_delete_cloud_pdf_text_content(),
          action: m.modal_delete_cloud_pdf_text_action(),
          cancel: m.modal_cancel(),
          destructive: true,
        },
        ctx.app,
      );

function syncSentences(state: PdfTextSyncState): string[] {
  switch (state._tag) {
    case "Off":
      return [offSentence(state.because)];
    case "Waiting":
      return [waitingSentence(state.for)];
    case "Uploading":
      return [
        m.settings_search_sync_pdf_text_progress({
          done: state.done,
          total: state.total,
        }),
      ];
    case "Ready":
      return [
        m.settings_search_sync_pdf_text_ready({ count: state.inCloud }),
        ...(state.notInCopy > 0
          ? [
              m.settings_search_sync_pdf_text_not_in_copy({
                count: state.notInCopy,
              }),
            ]
          : []),
        ...(state.notKept > 0
          ? [m.settings_search_sync_pdf_text_not_kept({ count: state.notKept })]
          : []),
      ];
    case "Failed":
      return [failedSentence(state.problem)];
    case "Purging":
      return [m.settings_search_sync_pdf_text_deleting()];
    case "PurgeFailed":
      return [
        ...(state.problem === "offline"
          ? [m.settings_account_load_failed_connection()]
          : []),
        m.settings_search_sync_pdf_text_delete_failed(),
      ];
  }
}

function offSentence(
  because: Extract<PdfTextSyncState, { _tag: "Off" }>["because"],
): string {
  switch (because) {
    case null:
      return m.settings_search_sync_pdf_text_off();
    case "deleted":
      return m.settings_search_sync_pdf_text_deleted();
    case "no-plan":
      return m.settings_search_sync_pdf_text_needs_plan();
    case "no-zotero":
      return m.settings_search_sync_pdf_text_needs_zotero();
    case "library-too-large":
      return m.settings_search_sync_pdf_text_library_too_large();
    case "sync-ended":
      return m.settings_search_sync_pdf_text_ended();
  }
}

function waitingSentence(
  reason: Extract<PdfTextSyncState, { _tag: "Waiting" }>["for"],
): string {
  switch (reason) {
    case "answer":
      return m.settings_search_sync_pdf_text_connecting();
    case "texts":
      return m.settings_search_sync_pdf_text_no_text({
        setting: m.settings_search_read_pdfs_name(),
      });
    case "library":
      return m.settings_search_sync_pdf_text_copying();
  }
}

function failedSentence(problem: CloudTextProblem): string {
  switch (problem) {
    case "offline":
      return m.settings_search_sync_pdf_text_offline();
    case "version":
      return m.settings_search_sync_pdf_text_version();
    case "no-plan":
      return m.settings_search_sync_pdf_text_plan_ended();
    case "no-zotero":
      return m.account_zotero_not_connected();
    default:
      return m.settings_search_sync_pdf_text_failed();
  }
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PdfTextSync: PdfTextSync;
  }
}
