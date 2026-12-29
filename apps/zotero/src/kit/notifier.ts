import type { Scope } from "effect";
import { Context, Effect, Layer } from "effect";

export type NotifierType = _ZoteroTypes.Notifier.Type;
export type NotifierListener = (
  ...args: Parameters<_ZoteroTypes.Notifier.Notify>
) => void;

export class ZoteroNotifier extends Context.Service<
  ZoteroNotifier,
  {
    /**
     * Zotero waits for what an observer returns before it notifies the next one,
     * so the listener returns nothing: it queues its work.
     */
    readonly observe: (
      types: readonly NotifierType[],
      name: string,
      listener: NotifierListener,
    ) => Effect.Effect<string, never, Scope.Scope>;
  }
>()("zotlit/zotero/ZoteroNotifier") {}

export const layerZoteroNotifier = Layer.succeed(ZoteroNotifier, {
  observe: Effect.fnUntraced(function* (
    types: readonly NotifierType[],
    name: string,
    listener: NotifierListener,
  ) {
    return yield* Effect.acquireRelease(
      Effect.sync(() =>
        Zotero.Notifier.registerObserver(
          {
            notify(...args) {
              listener(...args);
            },
          },
          [...types],
          name,
        ),
      ),
      (id) => Effect.sync(() => Zotero.Notifier.unregisterObserver(id)),
    );
  }),
});
