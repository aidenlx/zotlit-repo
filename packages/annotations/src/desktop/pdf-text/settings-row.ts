import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { Effect, Queue, Stream } from "effect";
import type { Setting, SettingGroupItem } from "obsidian";
import { ButtonComponent } from "obsidian";

import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { registerMigratingWindowEvent } from "@zotlit/obsidian-kit/disposables.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { fileSourceActive } from "@zotlit/plugin-services/obsidian/library-source/settings-rows.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { paintEach } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { dataSize } from "@zotlit/shared/storage-usage";

import {
  countSentences,
  preparingProgress,
  unsearchableSentences,
} from "#obsidian/pdf-text/counts.ts";
import { PdfTextReading, READ_PDFS_ROW } from "#obsidian/pdf-text/service.ts";

export function pdfReadingRow(
  ctx: SettingTabContext,
): SettingGroupItem<SettingsKey> {
  return {
    id: READ_PDFS_ROW,
    name: m.settings_search_read_pdfs_name(),
    desc: m.settings_search_read_pdfs_desc(),
    visible: () => fileSourceActive(ctx),
    render: (setting) => renderPdfReading(setting, ctx),
  };
}

const currentSettings = PluginSettings.use((settings) => settings.current);

function renderPdfReading(
  setting: Setting,
  ctx: SettingTabContext,
): () => void {
  const statusEl = createDiv({ attr: { role: "status" } });
  const desc = createFragment();
  desc.append(m.settings_search_read_pdfs_desc(), statusEl);
  setting.setDesc(desc);
  const { buttonEl } = new ButtonComponent(setting.controlEl)
    .setButtonText(m.settings_search_read_pdfs_delete())
    .setDestructive()
    .onClick(
      () =>
        void ctx.tab.run(
          confirmDelete(ctx),
          m.settings_failed_delete_pdf_texts(),
        ),
    );
  buttonEl.hide();
  setting.addToggle((toggle) => {
    toggle
      .setValue(ctx.tab.sync(currentSettings)["search.read-pdfs"])
      .onChange((value) => {
        void ctx.tab.run(
          PluginSettings.use((settings) =>
            settings.update({ "search.read-pdfs": value }),
          ),
          m.settings_failed_save(),
        );
      });
  });
  return ctx.tab.mount(
    Effect.gen(function* () {
      const { changes } = yield* PdfTextReading;
      yield* paintEach(
        Stream.zipLatest(changes, nowAndOnWindowFocus(statusEl)).pipe(
          Stream.mapEffect(([state]) =>
            Effect.map(storedBytes, (bytes) => ({
              text: statusSentences(state, bytes).join(" "),
              canDelete: bytes > 0,
            })),
          ),
          Stream.changes,
        ),
        ({ text, canDelete }) => {
          statusEl.setText(text);
          buttonEl.toggle(canDelete);
        },
      );
    }),
  );
}

const storedBytes = PdfTextReading.use((reading) => reading.storedBytes);

const confirmDelete = Effect.fnUntraced(function* (ctx: SettingTabContext) {
  const bytes = yield* storedBytes;
  const confirmed = yield* awaitConfirm(
    {
      title: m.modal_delete_pdf_texts_title(),
      content: m.modal_delete_pdf_texts_content({
        size: dataSize(bytes),
        setting: m.settings_search_read_pdfs_name(),
      }),
      action: m.settings_search_read_pdfs_delete(),
      cancel: m.modal_cancel(),
      destructive: true,
    },
    ctx.app,
  );
  if (!confirmed) return;
  yield* PdfTextReading.use((reading) => reading.deleteTexts);
  yield* ctx.tab.update;
});

/** Another vault can add or delete texts while this window is in the background. */
const nowAndOnWindowFocus = (el: HTMLElement) =>
  Stream.callback<void>((queue) =>
    Effect.acquireDisposable(
      Effect.sync(() => {
        Queue.offerUnsafe(queue, undefined);
        return registerMigratingWindowEvent(el, "focus", () => {
          Queue.offerUnsafe(queue, undefined);
        });
      }),
    ),
  );

function statusSentences(state: PdfTextState | null, bytes: number): string[] {
  if (state === null) return [];
  const progress = preparingProgress(state);
  if (progress !== null) {
    const preparing = m.settings_search_read_pdfs_progress(progress);
    return state._tag === "On"
      ? [preparing, ...unsearchableSentences(state)]
      : [noReadingSentence(state), preparing];
  }
  return [
    ...restingSentences(state),
    ...(bytes > 0
      ? [m.settings_search_read_pdfs_size({ size: dataSize(bytes) })]
      : []),
  ];
}

const noReadingSentence = ({
  _tag,
}: Exclude<PdfTextState, { _tag: "On" }>): string =>
  _tag === "NoReader"
    ? m.settings_search_read_pdfs_needs_reader()
    : m.settings_search_read_pdfs_off();

function restingSentences(state: PdfTextState): string[] {
  if (state._tag === "On") return countSentences(state);
  return [
    noReadingSentence(state),
    ...(state.searchable > 0
      ? [m.settings_search_read_pdfs_earlier({ count: state.searchable })]
      : []),
  ];
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PdfTextReading: PdfTextReading;
  }
}
