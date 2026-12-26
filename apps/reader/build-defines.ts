import { PDFJS_PACK_ENTRIES } from "@zotlit/pdf-reader/pack-entries";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import resources from "@zotlit/resources/package.json" with { type: "json" };
import { parseDocsSiteUrl } from "@zotlit/scripts/docs-site-url";
import { packRelease } from "@zotlit/scripts/shell/pack-releases";
import { PUBLISHED_PLUGINS } from "@zotlit/scripts/shell/plugins";

import packageJson from "./package.json" with { type: "json" };

/** The Reader accepts the pins of the Resource Pack that it reads, so that the two release together. */
export function readerPackPins(): ReturnType<typeof parsePackPins> {
  const pins = parsePackPins(resources);
  return Object.fromEntries(
    Object.values(PDFJS_PACK_ENTRIES).map((name) => {
      const pin = pins[name];
      if (!pin) throw new Error(`The Resource Pack pins no "${name}" entry`);
      return [name, pin];
    }),
  );
}

export const buildDefines = (
  dev: boolean,
  docsSiteUrl?: string,
): Record<string, string> => ({
  __DEV__: JSON.stringify(dev),
  __PLUGIN_ID__: JSON.stringify(packageJson.obsidian.id),
  __DOCS_SITE_URL__: JSON.stringify(parseDocsSiteUrl(docsSiteUrl)),
  __ANNOTATION_SUGGESTER_ENABLED__: JSON.stringify(false),
  __ACCEPTED_BINARIES__: JSON.stringify(readerPackPins()),
  __PACK_RELEASES__: JSON.stringify({
    core: packRelease(PUBLISHED_PLUGINS.resources, resources, { dev }),
  }),
});
