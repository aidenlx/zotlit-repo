import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackRelease } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type { PackInstallState } from "@zotlit/plugin-services/obsidian/managed-binary/pack-install.ts";
import { dataSize } from "@zotlit/shared/storage-usage";

import { isOlder } from "./plugin-version.ts";

export const ZOTLIT_ID = "zotlit";

/** Why the installed core Resource Pack does not serve this plugin. */
export type PackProblem =
  | { readonly state: "absent" }
  | {
      readonly state: "mismatch";
      readonly installed: string;
      readonly pinned: string;
    }
  /** The pack is the one of the installed ZotLit, so another plugin does not replace it. */
  | {
      readonly state: "update-needed";
      readonly of: "zotlit" | "this-plugin";
      readonly installed: string;
    }
  | { readonly state: "damaged"; readonly installed: string };

export type PackGateState =
  | { readonly state: "ready" }
  | PackProblem
  | { readonly state: "installing" }
  | { readonly state: "install-failed"; readonly cause: PackProblem };

/** ZotLit and the pack release together, so ZotLit works with the pack of its own version. */
export function versionProblem(
  installed: string | undefined,
  pinned: string,
): PackProblem | null {
  if (installed === undefined) return { state: "absent" };
  return installed === pinned ? null : { state: "mismatch", installed, pinned };
}

/** For a plugin that reads the pack of ZotLit: the pack serves it when it holds the entries that the plugin pins. */
export function entriesProblem({
  installed,
  pinned,
  held,
  besideZotlit,
}: {
  readonly installed: string;
  readonly pinned: string;
  readonly held: boolean;
  readonly besideZotlit: boolean;
}): PackProblem | null {
  if (held) return null;
  if (installed === pinned) return { state: "damaged", installed };
  if (!besideZotlit) return { state: "mismatch", installed, pinned };
  return {
    state: "update-needed",
    of: isOlder(installed, pinned) ? "zotlit" : "this-plugin",
    installed,
  };
}

export function gateState(
  problem: PackProblem | null,
  install: PackInstallState,
): PackGateState {
  if (problem === null) return { state: "ready" };
  switch (install) {
    case "idle":
      return problem;
    case "installing":
    case "installed":
      return { state: "installing" };
    case "failed":
      return { state: "install-failed", cause: problem };
  }
}

export type GateAction =
  | {
      readonly label: string;
      readonly kind: "install";
      readonly version: string;
    }
  | { readonly label: string; readonly kind: "open-page"; readonly id: string };

export interface GatePrompt {
  readonly text: string;
  readonly action: GateAction | null;
}

export function gatePrompt(
  now: Exclude<PackGateState, { state: "ready" }>,
  plugin: { readonly id: string; readonly name: string },
  { bytes, version: pinned }: Pick<PackRelease, "bytes" | "version">,
): GatePrompt {
  const pack = PACKS.core.name;
  const size = dataSize(bytes);
  // A damaged pack keeps its version, which can be the one that ZotLit chose.
  const problem = now.state === "install-failed" ? now.cause : now;
  const version = problem.state === "damaged" ? problem.installed : pinned;
  const install = (text: string, label: string): GatePrompt => ({
    text,
    action: { label, kind: "install", version },
  });
  switch (now.state) {
    case "absent":
      return install(
        m.settings_resource_pack_status_absent({ pack, size }),
        m.settings_resource_pack_install(),
      );
    case "mismatch": {
      const names = { ...now, plugin: plugin.name, pack, size };
      return isOlder(now.installed, now.pinned)
        ? install(
            m.settings_resource_pack_gate_older(names),
            m.settings_resource_pack_update(),
          )
        : install(
            m.settings_resource_pack_gate_newer(names),
            m.settings_resource_pack_install(),
          );
    }
    case "update-needed": {
      const names = { plugin: plugin.name, pack, installed: now.installed };
      const itself = now.of === "this-plugin";
      return {
        text: itself
          ? m.settings_resource_pack_gate_update_plugin(names)
          : m.settings_resource_pack_gate_update_zotlit(names),
        action: {
          label: m.settings_resource_pack_open(),
          kind: "open-page",
          id: itself ? plugin.id : ZOTLIT_ID,
        },
      };
    }
    case "damaged":
      return install(
        m.settings_resource_pack_status_damaged({ pack, size }),
        m.settings_resource_pack_reinstall(),
      );
    case "installing":
      return {
        text: m.settings_resource_pack_status_installing({ pack }),
        action: null,
      };
    case "install-failed":
      return install(
        m.settings_resource_pack_status_install_failed({ pack }),
        m.settings_resource_pack_try_again(),
      );
  }
}
