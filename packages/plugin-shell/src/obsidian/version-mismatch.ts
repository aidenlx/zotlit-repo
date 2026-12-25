import type { Plugin } from "obsidian";
import { getLanguage, normalizePath } from "obsidian";

import { confirm } from "@zotlit/obsidian-kit/confirm.ts";
import type { NoticeAction } from "@zotlit/obsidian-kit/notice.ts";
import { BaseNotice, noticeSteps } from "@zotlit/obsidian-kit/notice.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import { resolvePluginLocale } from "@zotlit/plugin-kernel/i18n/locale.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";

import type { UpdateSource, VersionCheck } from "./plugin-version.ts";
import { repairedFromKey, updateSource } from "./plugin-version.ts";

export type Held = Extract<VersionCheck, { kind: "older" | "repaired" }>;

export type HeldAction = "repair" | "open-plugin-page" | "start-anyway";

export interface HeldNotice {
  readonly title: string;
  readonly lines: readonly string[];
  readonly actions: readonly HeldAction[];
}

interface Versions {
  readonly plugin: string;
  readonly running: string;
  readonly required: string;
}

/**
 * The first stop offers no Start anyway: Repair, then the update, is safe from
 * each source, and Repair shows at once the held notice, which offers it.
 */
const HELD: Record<
  Held["kind"],
  Record<
    UpdateSource,
    {
      readonly lines: (versions: Versions) => readonly string[];
      readonly actions: readonly HeldAction[];
    }
  >
> = {
  older: {
    "plugin-page": {
      lines: ({ plugin, running, required }) => [
        m.notice_version_mismatch_explanation({
          plugin,
          running,
          manifest: required,
        }),
        ...noticeSteps([
          m.notice_version_mismatch_step_repair(),
          m.notice_version_mismatch_step_update(),
        ]),
        m.notice_version_mismatch_keeps_settings({ plugin }),
      ],
      actions: ["repair"],
    },
    brat: {
      lines: ({ plugin, running, required }) => [
        m.notice_version_mismatch_explanation({
          plugin,
          running,
          manifest: required,
        }),
        ...noticeSteps([
          m.notice_version_mismatch_step_repair(),
          m.notice_version_mismatch_step_update_brat({ plugin }),
        ]),
        m.notice_version_mismatch_keeps_settings_brat({ plugin }),
      ],
      actions: ["repair"],
    },
  },
  repaired: {
    "plugin-page": {
      lines: (versions) => [
        m.notice_version_mismatch_repaired_explanation(versions),
        ...noticeSteps([
          m.notice_version_mismatch_step_open(),
          m.notice_version_mismatch_step_update(),
        ]),
        m.notice_version_mismatch_start_anyway_hint(versions),
      ],
      actions: ["open-plugin-page", "start-anyway"],
    },
    brat: {
      lines: (versions) => [
        m.notice_version_mismatch_repaired_explanation(versions),
        m.notice_version_mismatch_update_brat(versions),
        m.notice_version_mismatch_start_anyway_hint(versions),
      ],
      actions: ["start-anyway"],
    },
  },
};

const required = (check: Held) =>
  check.kind === "older" ? check.manifest : check.required;

export function heldNotice(
  plugin: string,
  check: Held,
  listed: boolean,
): HeldNotice {
  const versions = {
    plugin,
    running: check.running,
    required: required(check),
  };
  const { lines, actions } =
    HELD[check.kind][updateSource(listed, versions.required)];
  return {
    title: m.notice_version_mismatch_title({ plugin }),
    lines: lines(versions),
    actions,
  };
}

/**
 * Obsidian offers an update when the version in the manifest is older than the
 * release. The plugin downloads nothing itself, and an uninstall would delete
 * `data.json` on each device that Sync reaches.
 */
export async function repairManifest(
  plugin: Plugin,
  { running, required }: Versions,
): Promise<void> {
  const { app, manifest } = plugin;
  app.saveLocalStorage(repairedFromKey(manifest.id), required);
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
}

function openPluginPage({ app, manifest }: Plugin): void {
  window.open(showPluginPage(manifest.id, app.vault.getName()));
}

export interface HeldEntry {
  readonly listed: boolean;
  /** Starts the build in this session, after the user confirms Start anyway. */
  readonly start: () => void;
}

export function showVersionMismatch(
  plugin: Plugin,
  check: Held,
  { listed, start }: HeldEntry,
): void {
  // No Language Pack loads before the start, so the notice reads the bundled target-locale subset.
  runtime.setTargetLocale(resolvePluginLocale(getLanguage()));
  const { app, manifest } = plugin;
  const show = (held: Held): void => {
    const versions = {
      plugin: manifest.name,
      running: held.running,
      required: required(held),
    };
    const run: Record<HeldAction, NoticeAction> = {
      repair: {
        label: m.notice_version_mismatch_repair(),
        run: () => {
          void repairManifest(plugin, versions).then(() => {
            show({
              kind: "repaired",
              running: held.running,
              required: versions.required,
            });
            if (updateSource(listed, versions.required) === "plugin-page")
              openPluginPage(plugin);
          });
        },
      },
      "open-plugin-page": {
        label: m.notice_version_mismatch_open_plugin_page(),
        run: () => openPluginPage(plugin),
      },
      "start-anyway": {
        label: m.notice_version_mismatch_start_anyway(),
        run: () => {
          void confirm(
            {
              title: m.notice_version_mismatch_start_anyway_title(versions),
              content: m.notice_version_mismatch_start_anyway_warning(versions),
              action: m.notice_version_mismatch_start_anyway(),
              cancel: m.notice_version_mismatch_cancel(),
              destructive: true,
            },
            app,
          ).then((confirmed) => {
            if (!confirmed) return;
            app.saveLocalStorage(repairedFromKey(manifest.id), null);
            start();
          });
        },
      },
    };
    const { title, lines, actions } = heldNotice(manifest.name, held, listed);
    const notice = new BaseNotice(
      { title, lines, actions: actions.map((action) => run[action]) },
      0,
    );
    // An update reloads the plugin; the notice of the older build goes with it.
    plugin.register(() => notice.hide());
  };
  show(check);
}
