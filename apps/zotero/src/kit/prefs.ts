import type { Scope } from "effect";
import { Context, Effect, Layer, Queue, Stream } from "effect";

export interface PaneOptions {
  readonly pluginID: string;
  readonly src: string;
  readonly label?: string;
  readonly scripts?: string[];
  readonly stylesheets?: string[];
}

export type PrefValue = boolean | string | number;

export class ZoteroPrefs extends Context.Service<
  ZoteroPrefs,
  {
    /** Without `global`, Zotero reads `extensions.zotero.<key>`. */
    readonly get: (key: string, global: boolean) => Effect.Effect<unknown>;
    readonly read: (key: string, global: boolean) => unknown;
    readonly set: (
      key: string,
      value: PrefValue,
      global: boolean,
    ) => Effect.Effect<void>;
    readonly changes: (key: string, global: boolean) => Stream.Stream<unknown>;
    readonly pane: (
      options: PaneOptions,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("zotlit/zotero/ZoteroPrefs") {}

const read = (key: string, global: boolean): unknown =>
  Zotero.Prefs.get(key, global);

export const layerZoteroPrefs = Layer.succeed(ZoteroPrefs, {
  get: Effect.fnUntraced(function* (key: string, global: boolean) {
    return yield* Effect.sync(() => read(key, global));
  }),
  read,
  set: Effect.fnUntraced(function* (
    key: string,
    value: PrefValue,
    global: boolean,
  ) {
    yield* Effect.sync(() => Zotero.Prefs.set(key, value, global));
  }),
  changes: (key, global) =>
    Stream.callback<unknown>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          Zotero.Prefs.registerObserver(
            key,
            () => {
              Queue.offerUnsafe(queue, read(key, global));
            },
            global,
          ),
        ),
        (id) => Effect.sync(() => Zotero.Prefs.unregisterObserver(id)),
      ),
    ),
  pane: Effect.fnUntraced(function* (options: PaneOptions) {
    yield* Effect.acquireRelease(
      Effect.promise(() => Zotero.PreferencePanes.register(options)),
      (id) => Effect.sync(() => Zotero.PreferencePanes.unregister(id)),
    );
  }),
});
