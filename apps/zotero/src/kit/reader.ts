import type { Scope } from "effect";
import { Context, Effect, Layer } from "effect";

import { failureFacts } from "@zotlit/shared/log-text";

import { getLogger } from "./log.ts";

import { ADDON_ID } from "#constant.ts";

const logger = getLogger(["zotlit", "zotero", "reader"]);

export type ReaderInstance = _ZoteroTypes.ReaderInstance;
export type InternalReader = ReaderInstance["_internalReader"];
type ReaderMenu = "createViewContextMenu" | "createAnnotationContextMenu";
export type ReaderMenuEvent<T extends ReaderMenu> =
  _ZoteroTypes.Reader.EventParams<T>;

export class ReaderKit extends Context.Service<
  ReaderKit,
  {
    /**
     * Zotero removes the listener by plugin ID after `shutdown`. Never call
     * `Reader.unregisterEventListener`: in Zotero 9.0.3 it keeps the named
     * listener and removes those of every other add-on.
     */
    readonly onMenu: <T extends ReaderMenu>(
      menu: T,
      handler: (event: ReaderMenuEvent<T>) => void,
    ) => Effect.Effect<void>;
    readonly byTabID: (tabID: string) => ReaderInstance | undefined;
    readonly open: () => readonly ReaderInstance[];
    readonly onStateUpdate: (
      internal: InternalReader,
      listener: () => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("zotlit/zotero/ReaderKit") {}

export const layerReaderKit = Layer.succeed(ReaderKit, {
  onMenu: Effect.fnUntraced(function* <T extends ReaderMenu>(
    menu: T,
    handler: (event: ReaderMenuEvent<T>) => void,
  ) {
    yield* Effect.sync(() =>
      Zotero.Reader.registerEventListener(
        menu,
        (event) => {
          // Zotero catches nothing here, so an error would drop the entries of the next add-on.
          try {
            handler(event);
          } catch (error) {
            logger.error("reader menu handler failed", {
              menu,
              ...failureFacts(error),
            });
          }
        },
        ADDON_ID,
      ),
    );
  }),
  byTabID: (tabID) => Zotero.Reader.getByTabID(tabID),
  open: () => Zotero.Reader._readers,
  onStateUpdate: Effect.fnUntraced(function* (
    internal: InternalReader,
    listener: () => void,
  ) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const original = internal._updateState;
        internal._updateState = function (this: InternalReader, ...args) {
          const updated = original.call(this, ...args);
          listener();
          return updated;
        };
        return original;
      }),
      (original) =>
        Effect.sync(() => {
          internal._updateState = original;
        }),
    );
  }),
});
