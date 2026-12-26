import type { PackName } from "#core/managed-binary/resource-pack.ts";
import type { SettingsKey } from "#obsidian/setting-tab/context.ts";
import type {
  SettingTabSyncEnv,
  SettingTabShape,
} from "#obsidian/setting-tab/effect-tab.ts";
import { Effect } from "effect";
import type { ButtonComponent, Setting, SettingDefinition } from "obsidian";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  PackBinaryRefusal,
  PackBinaryStatus,
} from "@zotlit/resource-pack/status.ts";
import { dataSize } from "@zotlit/shared/storage-usage";

import type { PackStatusApi } from "./pack-entry.ts";

import { packRelease, PACKS } from "#core/managed-binary/resource-pack.ts";
import { paintEach } from "#obsidian/setting-tab/effect-tab.ts";

export function openPackPage(pack: PackName): void {
  window.open(showPluginPage(PACKS[pack].id));
}

export type PackBinaryTag = Effect.Effect<
  Pick<PackStatusApi, "pack" | "check" | "changes">,
  never,
  SettingTabSyncEnv
>;

export interface PackBinaryCopy {
  id: string;
  name: string;
  desc: string;
  fallback?: string;
  checking?: string;
  ready?: string;
  licence?: { text: string; source: { text: string; url: string } };
}

export function packBinaryDefinition(
  tab: SettingTabShape,
  binary: PackBinaryTag,
  copy: PackBinaryCopy,
): SettingDefinition<SettingsKey> {
  return {
    id: copy.id,
    name: copy.name,
    desc: copy.desc,
    render: (setting) => renderStatus(setting, { tab, binary, copy }),
  };
}

export function packStatusSentence(
  pack: PackName,
  status: PackBinaryStatus,
): string {
  const name = PACKS[pack].name;
  const size = dataSize(packRelease(pack).bytes);
  switch (status.kind) {
    case "pack-absent":
      return m.settings_resource_pack_status_absent({ pack: name, size });
    case "pack-outdated":
      return m.settings_resource_pack_status_pack_outdated({
        pack: name,
        size,
      });
    case "plugin-outdated":
      return m.settings_resource_pack_status_plugin_outdated({ pack: name });
    case "pack-damaged":
      return m.settings_resource_pack_status_damaged({ pack: name, size });
    case "ready":
      return m.settings_resource_pack_status_ready({
        pack: name,
        version: status.version,
      });
    case "failed":
      return status.restartable
        ? m.settings_resource_pack_status_restart({ detail: status.detail })
        : m.settings_resource_pack_status_failed({ detail: status.detail });
  }
}

export const unreadableLibraryText = (
  pack: PackBinaryRefusal | null | undefined,
  other: string,
): string => (pack ? packStatusSentence("core", pack) : other);

export const packReaderId: Effect.Effect<string, never, PluginHost> =
  Effect.gen(function* () {
    return (yield* PluginHost).manifest.id;
  });

export type PackStatusTarget = "plugin-page" | "pack-page";

export function packStatusTarget(
  status: Pick<PackBinaryStatus, "kind"> | null,
): PackStatusTarget {
  return status?.kind === "plugin-outdated" ? "plugin-page" : "pack-page";
}

export function openPackStatusPage(
  pack: PackName,
  status: Pick<PackBinaryStatus, "kind"> | null,
  readerId: string,
): void {
  if (packStatusTarget(status) === "plugin-page")
    window.open(showPluginPage(readerId));
  else openPackPage(pack);
}

export function packRowText(
  pack: PackName,
  status: PackBinaryStatus | null,
  copy: Pick<PackBinaryCopy, "checking" | "ready" | "fallback">,
): string {
  if (status === null)
    return (
      copy.checking ??
      m.settings_resource_pack_status_checking({ pack: PACKS[pack].name })
    );
  const sentence = packStatusSentence(pack, status);
  if (status.kind === "ready") return copy.ready ?? sentence;
  return copy.fallback === undefined
    ? sentence
    : `${sentence} ${copy.fallback}`;
}

export interface PackRowPrompt {
  readonly text: string;
  readonly button: { readonly label: string; readonly run: () => void } | null;
}

/** Adds the status line and the one button of a pack to `setting`, and returns the function that paints them. */
export function packPromptRow(
  setting: Setting,
  desc: DocumentFragment,
): (prompt: PackRowPrompt) => void {
  const statusEl = desc.createDiv({ attr: { role: "status" } });
  setting.setDesc(desc);
  let run: (() => void) | undefined;
  let button: ButtonComponent | undefined;
  setting.addButton((component) => {
    button = component.onClick(() => run?.());
  });
  return (prompt) => {
    statusEl.setText(prompt.text);
    run = prompt.button?.run;
    // Obsidian's style of a button overrides the `hidden` attribute.
    button?.buttonEl.toggle(prompt.button !== null);
    if (prompt.button) button?.setButtonText(prompt.button.label);
  };
}

function renderStatus(
  setting: Setting,
  {
    tab,
    binary,
    copy,
  }: { tab: SettingTabShape; binary: PackBinaryTag; copy: PackBinaryCopy },
): () => void {
  const api = tab.sync(binary);
  const statusEl = createDiv({
    attr: { role: "status" },
    text: packRowText(api.pack, null, copy),
  });
  const desc = createFragment();
  desc.append(copy.desc);
  if (copy.licence) {
    const { text, source } = copy.licence;
    const licenceEl = desc.createDiv();
    licenceEl.append(
      `${text} `,
      createEl("a", { text: source.text, href: source.url }),
    );
  }
  desc.append(statusEl);
  setting.setDesc(desc);
  let shown: PackBinaryStatus | null = null;
  setting.addButton((button) =>
    button.setButtonText(m.settings_resource_pack_open()).onClick(() => {
      openPackStatusPage(api.pack, shown, tab.sync(packReaderId));
    }),
  );
  return tab.mount(
    Effect.gen(function* () {
      yield* Effect.forkScoped(api.check);
      yield* paintEach(api.changes, (status) => {
        shown = status;
        statusEl.setText(packRowText(api.pack, status, copy));
      });
    }),
  );
}
