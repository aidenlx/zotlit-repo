import type { App } from "obsidian";

import { docsUrl } from "./docs-url.ts";
import { openSettingsTab } from "./open-settings.ts";
import type { ZotlitPluginId } from "./plugin-page.ts";
import { PLUGIN_SOURCES, showPluginPage } from "./plugin-page.ts";

const BRAT_PLUGIN_ID = "obsidian42-brat";

export function openPluginSource(app: App, id: ZotlitPluginId): void {
  const source = PLUGIN_SOURCES[id];
  switch (source.from) {
    case "community-directory":
      window.open(showPluginPage(id));
      return;
    case "brat":
      // For a plugin that BRAT already has, **Add plugin** in the dialog of this link installs the newest version again, so an update uses it too.
      window.open(
        BRAT_PLUGIN_ID in app.plugins.plugins
          ? `obsidian://brat?plugin=${source.repository}`
          : docsUrl(source.installSteps),
      );
      return;
    case "pack-install":
      openSettingsTab(app, "community-plugins");
  }
}
