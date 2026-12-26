import type { PackName } from "#core/managed-binary/resource-pack.ts";
import type { App } from "obsidian";

import { fetchRange } from "@zotlit/resource-pack/fetch-range.ts";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { holdsEntries } from "@zotlit/resource-pack/reader.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

export interface PackLocation {
  readonly version: string;
  readonly url: string;
}

export function packLocation(app: App, pack: PackName): PackLocation | null {
  const installed = app.plugins.manifests[PACKS[pack].id];
  if (!installed?.dir) return null;
  const url = app.vault.adapter.getResourcePath(`${installed.dir}/main.js`);
  const query = url.lastIndexOf("?");
  return {
    version: installed.version,
    url: query < 0 ? url : url.slice(0, query),
  };
}

/** Whether the index of the pack names each pinned entry with its hash. */
export async function packHolds(
  { url }: Pick<PackLocation, "url">,
  pins: PackPins,
): Promise<boolean> {
  const accepted = Object.entries(pins).map(([name, pin]) => ({
    name,
    ...pin,
  }));
  return holdsEntries(fetchRange(url), accepted).catch(() => false);
}
