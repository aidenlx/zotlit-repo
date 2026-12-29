import type { PrefValue } from "#kit/prefs.ts";
import type { PluginPrefKey } from "#types/prefs.ts";
import type { Stream } from "effect";
import { Context, Effect, Layer } from "effect";

import { L10n } from "#kit/l10n.ts";
import { ZoteroPrefs } from "#kit/prefs.ts";

export class CompanionPrefs extends Context.Service<
  CompanionPrefs,
  {
    readonly get: (key: PluginPrefKey) => Effect.Effect<unknown>;
    readonly read: (key: PluginPrefKey) => unknown;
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
      read: (key) => prefs.read(key, true),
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
        scripts: ["prefs-start.js"],
        stylesheets:
          __PREFS_VARIANT__ === "x" || __PREFS_VARIANT__ === "b"
            ? []
            : ["prefs.css"],
      });
    }),
  );
