import readerPack from "@zotlit/reader-pack/package.json" with { type: "json" };
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import { parseDocsSiteUrl } from "@zotlit/scripts/docs-site-url";
import { packRelease } from "@zotlit/scripts/shell/pack-releases";
import { PUBLISHED_PLUGINS } from "@zotlit/scripts/shell/plugins";

import packageJson from "./package.json" with { type: "json" };

export const buildDefines = (
  dev: boolean,
  docsSiteUrl?: string,
): Record<string, string> => ({
  __DEV__: JSON.stringify(dev),
  __PLUGIN_ID__: JSON.stringify(packageJson.obsidian.id),
  __DOCS_SITE_URL__: JSON.stringify(parseDocsSiteUrl(docsSiteUrl)),
  __ANNOTATION_SUGGESTER_ENABLED__: JSON.stringify(false),
  __ACCEPTED_BINARIES__: JSON.stringify(parsePackPins(readerPack)),
  __PACK_RELEASES__: JSON.stringify({
    reader: packRelease(PUBLISHED_PLUGINS["reader-pack"], readerPack, { dev }),
  }),
});
