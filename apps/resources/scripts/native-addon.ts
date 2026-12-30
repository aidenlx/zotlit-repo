import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { TreeBuild } from "@zotlit/search-tokenizer/libraries.ts";
import { ADDON_TARGETS } from "@zotlit/search-tokenizer/libraries.ts";

import type { BinaryEntries } from "./search-tokenizer.ts";
import { binarySources } from "./search-tokenizer.ts";

const SOURCE =
  "https://github.com/aidenlx/zotlit-repo/tree/main/packages/native";

export async function nativeAddonEntries(
  pins: PackPins,
  tree: TreeBuild,
): Promise<BinaryEntries> {
  const sources = await binarySources(ADDON_TARGETS, pins, tree);
  return {
    sources,
    notice: `${sources.map(({ name }) => name).join(", ")}: the Native Addon of ZotLit, a Node-API addon for macOS, AGPL-3.0-or-later. Source code: ${SOURCE}`,
  };
}
