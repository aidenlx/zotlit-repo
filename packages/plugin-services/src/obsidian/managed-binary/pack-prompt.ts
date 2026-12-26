import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import { dataSize } from "@zotlit/shared/storage-usage";

import type { PackInstallState } from "./pack-install.ts";

import { packRelease, PACKS } from "#core/managed-binary/resource-pack.ts";

export interface PackButton {
  readonly label: string;
  readonly does: "install" | "open-pack-page" | "open-plugin-page";
}

export interface PackPrompt {
  readonly text: string;
  readonly button: PackButton | null;
}

/** What a feature says about the Pandoc pack, and the one button that helps. */
export function packPrompt(
  status: PackBinaryStatus | null,
  install: PackInstallState,
): PackPrompt {
  const { name: pack } = PACKS.pandoc;
  const installs = (text: string, label: string): PackPrompt => ({
    text,
    button: { label, does: "install" },
  });
  if (status?.kind !== "ready" && install === "installing")
    return {
      text: m.settings_resource_pack_status_installing({ pack }),
      button: null,
    };
  if (status?.kind !== "ready" && install === "failed")
    return installs(
      m.settings_resource_pack_status_install_failed({ pack }),
      m.settings_resource_pack_try_again(),
    );
  if (status === null)
    return {
      text: m.settings_resource_pack_status_checking({ pack }),
      button: null,
    };
  const size = dataSize(packRelease("pandoc").bytes);
  switch (status.kind) {
    case "pack-absent":
      return installs(
        m.settings_resource_pack_status_absent({ pack, size }),
        m.settings_resource_pack_install(),
      );
    case "pack-outdated":
      return installs(
        m.settings_resource_pack_status_pack_outdated({ pack, size }),
        m.settings_resource_pack_update(),
      );
    case "pack-damaged":
      return installs(
        m.settings_resource_pack_status_damaged({ pack, size }),
        m.settings_resource_pack_reinstall(),
      );
    case "plugin-outdated":
      return {
        text: m.settings_resource_pack_status_plugin_outdated({ pack }),
        button: {
          label: m.settings_resource_pack_open(),
          does: "open-plugin-page",
        },
      };
    case "ready":
    case "failed":
      return {
        text: statusSentence(status),
        button: {
          label: m.settings_resource_pack_open(),
          does: "open-pack-page",
        },
      };
  }
}

function statusSentence(
  status: Extract<PackBinaryStatus, { readonly kind: "ready" | "failed" }>,
): string {
  if (status.kind === "ready")
    return m.settings_resource_pack_status_ready({
      pack: PACKS.pandoc.name,
      version: status.version,
    });
  return status.restartable
    ? m.settings_resource_pack_status_restart({ detail: status.detail })
    : m.settings_resource_pack_status_failed({ detail: status.detail });
}

export function runPackButton(
  { does }: PackButton,
  {
    readerId,
    install,
  }: { readonly readerId: string; readonly install: () => void },
): void {
  switch (does) {
    case "install":
      return install();
    case "open-pack-page":
      window.open(showPluginPage(PACKS.pandoc.id));
      return;
    case "open-plugin-page":
      window.open(showPluginPage(readerId));
  }
}
