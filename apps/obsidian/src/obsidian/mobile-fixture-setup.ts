import { writeSecret } from "@zotlit/obsidian-kit/obsidian-secret-storage.ts";
import {
  CONSENTED_ACCOUNT_KEY,
  PENDING_REMOVAL_KEY,
  SIGN_IN_MATCHES_KEY,
  TURNED_OFF_KEY,
} from "@zotlit/plugin-services/obsidian/library-source/consent.ts";
import {
  LIBRARY_SOURCE_KEY,
  ONLINE_LIBRARY_ROOT_KEY,
  WEB_API_KEY_SECRET_KEY,
  WEB_API_URL_KEY,
} from "@zotlit/plugin-services/obsidian/library-source/storage-keys.ts";
import {
  deleteVaultPool,
  openOrigin,
} from "@zotlit/plugin-services/obsidian/library-source/stored-replica.ts";
import type { StartShell } from "@zotlit/plugin-shell/obsidian/entry.ts";
import { replicaDirectory } from "@zotlit/zotero-reads/client/web-worker.ts";

import { readMobileFixtureMarker } from "./mobile-fixture-marker.ts";

export function withMobileFixtureSetup(start: StartShell): StartShell {
  return async (plugin) => {
    const { app, manifest } = plugin;
    const { adapter, configDir } = app.vault;
    const dir = manifest.dir ?? `${configDir}/plugins/${manifest.id}`;
    const marker = `${dir}/mobile-fixture-setup.json`;
    // oxlint-disable-next-line zotlit-errors/no-exists-check-before-file-op -- this setup runs on Obsidian Mobile, whose adapter fails with no errno
    if (await adapter.exists(marker)) {
      const { address, key, reset } = readMobileFixtureMarker(
        await adapter.read(marker),
      );
      if (reset) {
        await using stack = new AsyncDisposableStack();
        await plugin.waitForPreviousAndHoldRelease(stack);
        await deleteVaultPool(openOrigin, replicaDirectory(app.appId));
        for (const key of [
          CONSENTED_ACCOUNT_KEY,
          PENDING_REMOVAL_KEY,
          SIGN_IN_MATCHES_KEY,
          TURNED_OFF_KEY,
        ])
          app.saveLocalStorage(key, null);
      }
      const secret = "zotlit-mobile-fixture";
      writeSecret(app.secretStorage, secret, key);
      app.saveLocalStorage(WEB_API_KEY_SECRET_KEY, secret);
      app.saveLocalStorage(WEB_API_URL_KEY, address);
      app.saveLocalStorage(ONLINE_LIBRARY_ROOT_KEY, "web");
      app.saveLocalStorage(LIBRARY_SOURCE_KEY, "web-api");
      await adapter.remove(marker);
    }
    return start(plugin);
  };
}
