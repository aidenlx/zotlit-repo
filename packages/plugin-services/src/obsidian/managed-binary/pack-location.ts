import type { PackName } from "#core/managed-binary/resource-pack.ts";
import type { App } from "obsidian";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

export interface PackLocation {
  readonly version: string;
  /** The vault path of the pack file. */
  readonly path: string;
}

export function packLocation(
  app: Pick<App, "plugins">,
  pack: PackName,
): PackLocation | null {
  const installed = app.plugins.manifests[PACKS[pack].id];
  if (!installed?.dir) return null;
  return { version: installed.version, path: `${installed.dir}/main.js` };
}
