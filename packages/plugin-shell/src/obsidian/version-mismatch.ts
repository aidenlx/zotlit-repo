import type { Plugin } from "obsidian";
import { getLanguage, normalizePath } from "obsidian";

import { confirm } from "@zotlit/obsidian-kit/confirm.ts";
import type {
  NoticeAction,
  NoticeContent,
} from "@zotlit/obsidian-kit/notice.ts";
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

interface HeldRow<Action extends HeldAction> {
  readonly lines: (versions: Versions) => readonly string[];
  readonly actions: readonly Action[];
}

const HELD: {
  readonly older: Record<
    UpdateSource,
    HeldRow<Exclude<HeldAction, "start-anyway">>
  >;
  readonly repaired: Record<UpdateSource, HeldRow<HeldAction>>;
} = {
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
  readonly startAnyway: () => void;
}

type HeldState =
  | Held
  | { readonly kind: "repairing"; readonly held: Held }
  | {
      readonly kind: "repair-failed";
      readonly held: Held;
      readonly reason: string;
    }
  | { readonly kind: "confirming"; readonly held: Held }
  | { readonly kind: "started" };

export function showVersionMismatch(
  plugin: Plugin,
  check: Held,
  { listed, startAnyway }: HeldEntry,
): void {
  // No Language Pack loads before the start, so the notice reads the bundled target-locale subset.
  runtime.setTargetLocale(resolvePluginLocale(getLanguage()));
  const { app, manifest } = plugin;
  const versionsOf = (held: Held): Versions => ({
    plugin: manifest.name,
    running: held.running,
    required: required(held),
  });
  let shown: BaseNotice | undefined;
  plugin.register(() => shown?.hide());
  const notify = (content: NoticeContent): void => {
    shown = new BaseNotice(content, 0);
  };
  const noticeOf = (held: Held) => {
    const actions: Record<HeldAction, NoticeAction> = {
      repair: {
        label: m.notice_version_mismatch_repair(),
        run: () => enter({ kind: "repairing", held }),
      },
      "open-plugin-page": {
        label: m.notice_version_mismatch_open_plugin_page(),
        run: () => {
          openPluginPage(plugin);
          enter(held);
        },
      },
      "start-anyway": {
        label: m.notice_version_mismatch_start_anyway(),
        run: () => enter({ kind: "confirming", held }),
      },
    };
    const notice = heldNotice(manifest.name, held, listed);
    return {
      ...notice,
      actions: notice.actions.map((action) => actions[action]),
    };
  };
  const repair = async (held: Held): Promise<HeldState> => {
    const versions = versionsOf(held);
    try {
      await repairManifest(plugin, versions);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { kind: "repair-failed", held, reason };
    }
    if (updateSource(listed, versions.required) === "plugin-page")
      openPluginPage(plugin);
    return {
      kind: "repaired",
      running: held.running,
      required: versions.required,
    };
  };
  const confirmStart = async (held: Held): Promise<HeldState> => {
    const versions = versionsOf(held);
    const confirmed = await confirm(
      {
        title: m.notice_version_mismatch_start_anyway_title(versions),
        content: m.notice_version_mismatch_start_anyway_warning(versions),
        action: m.notice_version_mismatch_start_anyway(),
        cancel: m.notice_version_mismatch_cancel(),
        destructive: true,
      },
      app,
    );
    return confirmed ? { kind: "started" } : held;
  };
  const enter = (state: HeldState): void => {
    shown?.hide();
    switch (state.kind) {
      case "older":
      case "repaired":
        return notify(noticeOf(state));
      case "repairing":
        notify({
          title: m.notice_version_mismatch_repairing({ plugin: manifest.name }),
          progress: "indeterminate",
        });
        void repair(state.held).then(enter);
        return;
      case "repair-failed": {
        const { reason } = state;
        const notice = noticeOf(state.held);
        return notify({
          ...notice,
          lines: [
            m.notice_version_mismatch_repair_failed({ reason }),
            ...notice.lines,
          ],
        });
      }
      case "confirming":
        void confirmStart(state.held).then(enter);
        return;
      case "started":
        app.saveLocalStorage(repairedFromKey(manifest.id), null);
        startAnyway();
    }
  };
  enter(check);
}
