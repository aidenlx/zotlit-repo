import * as v from "valibot";

import {
  LIBRARY_SOURCE_KEY,
  WEB_API_KEY_SECRET_KEY,
} from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { StartShell } from "@zotlit/plugin-shell/obsidian/entry.ts";

const setupSchema = v.object({
  address: v.string(),
  key: v.string(),
});

export function withMobileFixtureSetup(start: StartShell): StartShell {
  return async (plugin) => {
    const { app, manifest } = plugin;
    const { adapter, configDir } = app.vault;
    const dir = manifest.dir ?? `${configDir}/plugins/${manifest.id}`;
    const marker = `${dir}/mobile-fixture-setup.json`;
    if (await adapter.exists(marker)) {
      const { address, key } = v.parse(
        setupSchema,
        JSON.parse(await adapter.read(marker)),
      );
      const secret = "zotlit-mobile-fixture";
      app.secretStorage.setSecret(secret, key);
      app.saveLocalStorage(WEB_API_KEY_SECRET_KEY, secret);
      app.saveLocalStorage("zotlit-zotero-web-api-url", address);
      app.saveLocalStorage("zotlit-online-library-root", "web");
      app.saveLocalStorage(LIBRARY_SOURCE_KEY, "web-api");
      await adapter.remove(marker);
    }
    return start(plugin);
  };
}
