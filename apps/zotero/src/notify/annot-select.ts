import type { InternalReader, ReaderInstance } from "#kit/reader.ts";
import { Effect, Equal, FiberMap, FiberSet, Layer } from "effect";

import { NotifySender } from "./send.ts";
import { currentSelection, notifyEnabled } from "./shared.ts";

import { Library } from "#kit/library.ts";
import { getLogger } from "#kit/log.ts";
import { ZoteroNotifier } from "#kit/notifier.ts";
import { ReaderKit } from "#kit/reader.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const logger = getLogger(["zotlit", "zotero", "notify", "annot-select"]);

export const layerAnnotSelectNotify = Layer.effectDiscard(
  Effect.gen(function* () {
    const { send } = yield* NotifySender;
    const notifier = yield* ZoteroNotifier;
    const library = yield* Library;
    const readers = yield* ReaderKit;
    const prefs = yield* CompanionPrefs;
    const run = yield* FiberSet.makeRuntime();
    const hook = yield* FiberMap.makeRuntime<never, ReaderInstance>();
    const hooked = new WeakMap<ReaderInstance, InternalReader>();

    const watch = Effect.fnUntraced(function* (reader: ReaderInstance) {
      yield* Effect.promise(() => reader._initPromise);
      const internal = reader._internalReader;
      const attachmentID = reader.itemID;
      if (internal == null || typeof attachmentID !== "number") return;
      const libraryID = library.item(attachmentID)?.libraryID;
      if (typeof libraryID !== "number") return;

      let lastSig = currentSelection(library, reader, libraryID).join(",");
      const flush = () => {
        if (!notifyEnabled(prefs)) return;
        const selected = currentSelection(library, reader, libraryID);
        const sig = selected.join(",");
        if (sig === lastSig) return;
        lastSig = sig;
        const attachmentID = reader.itemID;
        if (typeof attachmentID !== "number") return;
        const itemID = library.item(attachmentID)?.parentItemID;
        if (typeof itemID !== "number") return;
        logger.debug("annot selection changed", {
          itemID,
          attachmentID,
          count: selected.length,
        });
        run(
          send({
            event: "reader/annot-select",
            itemID,
            attachmentID,
            selected,
          }),
        );
      };
      yield* readers.onStateUpdate(internal, () => {
        try {
          flush();
        } catch (error) {
          logger.error("annot-select flush failed", { attachmentID, error });
        }
      });
      hooked.set(reader, internal);
      logger.debug("hooked reader for annot select", { attachmentID });
      return yield* Effect.never;
    }, Effect.scoped);

    const sweep = () => {
      for (const reader of readers.open())
        // FiberMap hashes an object key by its fields, and a reader reaches its window and items.
        hook(Equal.byReferenceUnsafe(reader), watch(reader), {
          onlyIfMissing: hooked.get(reader) === reader._internalReader,
        });
    };

    const id = yield* notifier.observe(
      ["tab"],
      "zotlit-notify-annot-select",
      (_event, type) => {
        if (type === "tab") sweep();
      },
    );
    sweep();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => logger.debug("unregistered annot-select notifier")),
    );
    logger.debug("registered annot-select notifier", { id });
  }),
);
