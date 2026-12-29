import type { PrefValue } from "#kit/prefs.ts";
import type { PluginPrefKey } from "#types/prefs.ts";
import type { Stream } from "effect";
import { Context, Effect, Layer } from "effect";

import { L10n } from "#kit/l10n.ts";
import { ZoteroPrefs } from "#kit/prefs.ts";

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

export class CompanionPrefs extends Context.Service<
  CompanionPrefs,
  {
    readonly get: (key: PluginPrefKey) => Effect.Effect<unknown>;
    readonly set: (key: PluginPrefKey, value: PrefValue) => Effect.Effect<void>;
    readonly changes: (key: PluginPrefKey) => Stream.Stream<unknown>;
  }
>()("zotlit/zotero/CompanionPrefs") {}

export const layerCompanionPrefs = Layer.effect(
  CompanionPrefs,
  Effect.gen(function* () {
    const prefs = yield* ZoteroPrefs;
    return CompanionPrefs.of({
      get: Effect.fnUntraced(function* (key: PluginPrefKey) {
        return yield* prefs.get(key, true);
      }),
      set: Effect.fnUntraced(function* (key: PluginPrefKey, value: PrefValue) {
        yield* prefs.set(key, value, true);
      }),
      changes: (key) => prefs.changes(key, true),
    });
  }),
);

export const layerPrefPane = (pluginID: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const l10n = yield* L10n;
      const prefs = yield* ZoteroPrefs;
      const label = yield* l10n.formatValue({ id: "zotlit-prefs-pane-label" });
      yield* prefs.pane({
        pluginID,
        src: "prefs.xhtml",
        label: label ?? undefined,
      });
    }),
  );
