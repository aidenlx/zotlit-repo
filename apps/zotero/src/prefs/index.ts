import type { PluginPrefKey } from "#types/prefs.ts";

import { formatValue } from "#lib/l10n.ts";

type PrefValue = boolean | string | number;

export const prefs = {
  get<T extends PrefValue = PrefValue>(k: PluginPrefKey): T | undefined {
    return Zotero.Prefs.get(k, true) as T | undefined;
  },
  set(k: PluginPrefKey, v: PrefValue): void {
    Zotero.Prefs.set(k, v, true);
  },
  onChange<T extends PrefValue = PrefValue>(
    k: PluginPrefKey,
    cb: (v: T | undefined) => void,
  ): () => void {
    const id = Zotero.Prefs.registerObserver(
      k,
      () => cb(prefs.get<T>(k)),
      true,
    );
    return () => Zotero.Prefs.unregisterObserver(id);
  },
};

// Zotero's own file sync settings. Without the global flag, Zotero.Prefs
// reads and writes extensions.zotero.<key>.
export type ZoteroStoragePrefKey =
  `sync.storage.${"enabled" | "protocol" | "scheme" | "url" | "username" | "verified"}`;

export const zoteroStoragePrefs = {
  get(k: ZoteroStoragePrefKey): unknown {
    return Zotero.Prefs.get(k);
  },
  set(k: ZoteroStoragePrefKey, v: PrefValue): void {
    Zotero.Prefs.set(k, v);
  },
};

export async function registerPrefPane(pluginID: string): Promise<void> {
  const label = await formatValue("zotlit-prefs-pane-label");
  await Zotero.PreferencePanes.register({
    pluginID,
    src: "prefs.xhtml",
    label: label ?? undefined,
  });
}
