import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackRelease } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type { PackInstallState } from "@zotlit/plugin-services/obsidian/managed-binary/pack-install.ts";
import { dataSize } from "@zotlit/shared/storage-usage";

import { isOlder } from "./plugin-version.ts";

export type PackProblem =
  | { readonly state: "absent" }
  | { readonly state: "mismatch"; readonly installed: string }
  | { readonly state: "damaged" };

export type PackGateState =
  | { readonly state: "ready" }
  | PackProblem
  | { readonly state: "installing" }
  | { readonly state: "install-failed" };

export function versionProblem(
  installed: string | undefined,
  pinned: string,
): PackProblem | null {
  if (installed === undefined) return { state: "absent" };
  return installed === pinned ? null : { state: "mismatch", installed };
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
      return { state: "install-failed" };
  }
}

export interface GatePrompt {
  readonly text: string;
  /** The label of the button that installs the pinned version of the pack. */
  readonly install: string | null;
}

export function gatePrompt(
  now: Exclude<PackGateState, { state: "ready" }>,
  {
    plugin,
    pack,
    release,
  }: {
    readonly plugin: string;
    readonly pack: string;
    readonly release: Pick<PackRelease, "version" | "bytes">;
  },
): GatePrompt {
  const size = dataSize(release.bytes);
  switch (now.state) {
    case "absent":
      return {
        text: m.settings_resource_pack_status_absent({ pack, size }),
        install: m.settings_resource_pack_install(),
      };
    case "mismatch": {
      const { installed } = now;
      const pinned = release.version;
      const names = { plugin, pack, installed, pinned, size };
      return isOlder(installed, pinned)
        ? {
            text: m.settings_resource_pack_gate_older(names),
            install: m.settings_resource_pack_update(),
          }
        : {
            text: m.settings_resource_pack_gate_newer(names),
            install: m.settings_resource_pack_install(),
          };
    }
    case "damaged":
      return {
        text: m.settings_resource_pack_status_damaged({ pack, size }),
        install: m.settings_resource_pack_reinstall(),
      };
    case "installing":
      return {
        text: m.settings_resource_pack_status_installing({ pack }),
        install: null,
      };
    case "install-failed":
      return {
        text: m.settings_resource_pack_status_install_failed({ pack }),
        install: m.settings_resource_pack_try_again(),
      };
  }
}
