import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { Effect, Stream } from "effect";
import { stat } from "node:fs/promises";
import type { Setting, SettingGroupItem } from "obsidian";

import { requireElectronRemote } from "@zotlit/obsidian-desktop/require.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { pdfTextPath } from "@zotlit/plugin-services/desktop/library-source/stored-replica.ts";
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
  readingProgress,
  unsearchableSentences,
} from "#obsidian/pdf-text/counts.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";

export function pdfReadingRow(
  ctx: SettingTabContext,
): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_search_read_pdfs",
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
  setting.setDesc(desc).addToggle((toggle) => {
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
        changes.pipe(Stream.mapEffect((state) => statusSentences(state))),
        (sentences) => statusEl.setText(sentences.join(" ")),
      );
    }),
  );
}

const statusSentences = Effect.fnUntraced(function* (
  state: PdfTextState | null,
) {
  if (state === null) return [];
  // The size grows with each PDF, and it is read again only after the pass.
  if (state._tag === "Reading")
    return [
      m.settings_search_read_pdfs_progress(readingProgress(state)),
      ...unsearchableSentences(state),
    ];
  const bytes = yield* Effect.promise(() => storedBytes());
  return [
    ...restingSentences(state),
    ...(bytes > 0
      ? [m.settings_search_read_pdfs_size({ size: dataSize(bytes) })]
      : []),
  ];
});

function restingSentences(
  state: Exclude<PdfTextState, { _tag: "Reading" }>,
): string[] {
  if (state._tag === "Done") return countSentences(state);
  return [
    state._tag === "NoReader"
      ? m.settings_search_read_pdfs_needs_reader()
      : m.settings_search_read_pdfs_off(),
    ...(state.hasTexts ? [m.settings_search_read_pdfs_earlier()] : []),
  ];
}

async function storedBytes(): Promise<number> {
  const path = pdfTextPath(requireElectronRemote().app.getPath("userData"));
  const sizes = await Promise.all(
    ["", "-wal", "-shm"].map(async (suffix) => {
      const file = await stat(path + suffix).catch(() => null);
      return file?.size ?? 0;
    }),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PdfTextReading: PdfTextReading;
  }
}
