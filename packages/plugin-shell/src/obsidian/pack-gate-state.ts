import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackRelease } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type { PackInstallState } from "@zotlit/plugin-services/obsidian/managed-binary/pack-install.ts";
import { dataSize } from "@zotlit/shared/storage-usage";

import { isOlder } from "./plugin-version.ts";

export const ZOTLIT_ID = "zotlit";

/** Why the installed core Resource Pack does not serve this plugin. */
export type PackProblem =
  | { readonly state: "absent"; readonly pinned: string }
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
  if (installed === undefined) return { state: "absent", pinned };
  return installed === pinned ? null : { state: "mismatch", installed, pinned };
}

/**
 * For a plugin that reads the pack of ZotLit: the pack serves it when it holds the entries that the plugin pins.
 * `zotlit` is the version of the installed ZotLit. It decides the pack, so this plugin asks for no other one beside it.
 */
export function entriesProblem({
  installed,
  pinned,
  held,
  zotlit,
}: {
  readonly installed: string | undefined;
  readonly pinned: string;
  readonly held: boolean;
  readonly zotlit: string | undefined;
}): PackProblem | null {
  if (held) return null;
  if (installed === undefined)
    return {
      state: "absent",
      // A ZotLit older than this pin can be one from before the pack, with no pack of its version.
      pinned: zotlit !== undefined && isOlder(pinned, zotlit) ? zotlit : pinned,
    };
  if (installed === pinned) return { state: "damaged", installed };
  if (zotlit === undefined) return { state: "mismatch", installed, pinned };
  if (isOlder(installed, zotlit))
    return { state: "mismatch", installed, pinned: zotlit };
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
  { bytes }: Pick<PackRelease, "bytes">,
): GatePrompt {
  const pack = PACKS.core.name;
  const size = dataSize(bytes);
  const install = (
    of: PackProblem,
    text: string,
    label: string,
  ): GatePrompt => ({
    text,
    action: {
      label,
      kind: "install",
      // A damaged pack keeps its version, which can be the one that ZotLit chose.
      version: "pinned" in of ? of.pinned : of.installed,
    },
  });
  switch (now.state) {
    case "absent":
      return install(
        now,
        m.settings_resource_pack_status_absent({ pack, size }),
        m.settings_resource_pack_install(),
      );
    case "mismatch": {
      const names = { ...now, plugin: plugin.name, pack, size };
      return isOlder(now.installed, now.pinned)
        ? install(
            now,
            m.settings_resource_pack_gate_older(names),
            m.settings_resource_pack_update(),
          )
        : install(
            now,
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
        now,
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
        now.cause,
        m.settings_resource_pack_status_install_failed({ pack }),
        m.settings_resource_pack_try_again(),
      );
  }
}
