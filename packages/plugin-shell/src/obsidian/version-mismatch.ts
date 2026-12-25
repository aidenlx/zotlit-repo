import type { Plugin } from "obsidian";
import { getLanguage, normalizePath } from "obsidian";

import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { BaseNotice, noticeSteps } from "@zotlit/obsidian-kit/notice.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import { resolvePluginLocale } from "@zotlit/plugin-kernel/i18n/locale.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";

import type { VersionCheck } from "./plugin-version.ts";

type Mismatch = Extract<VersionCheck, { kind: "mismatch" }>;

export function versionMismatchNotice(
  plugin: string,
  { running, manifest }: Mismatch,
  repair: () => void,
): NoticeContent {
  return {
    title: m.notice_version_mismatch_title({ plugin }),
    lines: [
      m.notice_version_mismatch_explanation({ plugin, running, manifest }),
      ...noticeSteps([
        m.notice_version_mismatch_step_repair(),
        m.notice_version_mismatch_step_update(),
      ]),
      m.notice_version_mismatch_keeps_settings({ plugin }),
    ],
    actions: [{ label: m.notice_version_mismatch_repair(), run: repair }],
  };
}

/**
 * Obsidian offers an update when the version in the manifest is older than the
 * release. The plugin downloads nothing itself, and an uninstall would delete
 * `data.json` on each device that Sync reaches.
 */
export async function repairManifest(
  plugin: Plugin,
  running: string,
): Promise<void> {
  const { app, manifest } = plugin;
  const dir =
    manifest.dir ??
    normalizePath(`${app.vault.configDir}/plugins/${manifest.id}`);
  const path = `${dir}/manifest.json`;
  const { adapter } = app.vault;
  const stored = JSON.parse(await adapter.read(path)) as object;
  await adapter.write(
    path,
    JSON.stringify({ ...stored, version: running }, null, 2),
  );
  await app.plugins.loadManifest(dir);
  window.open(showPluginPage(manifest.id, app.vault.getName()));
}

export function showVersionMismatch(plugin: Plugin, mismatch: Mismatch): void {
  // No Language Pack loads before the start, so the notice reads the bundled target-locale subset.
  runtime.setTargetLocale(resolvePluginLocale(getLanguage()));
  new BaseNotice(
    versionMismatchNotice(plugin.manifest.name, mismatch, () => {
      void repairManifest(plugin, mismatch.running);
    }),
    0,
  );
}
