import type { ReaderInstance } from "#kit/reader.ts";
import { Effect, FiberSet, Layer } from "effect";

import type { NotifyEventInput } from "./send.ts";
import { NotifySender } from "./send.ts";
import { currentSelection, notifyEnabled } from "./shared.ts";

import { Library } from "#kit/library.ts";
import { getLogger } from "#kit/log.ts";
import { ZoteroNotifier } from "#kit/notifier.ts";
import { ReaderKit } from "#kit/reader.ts";
import { ZoteroWindows } from "#kit/windows.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const logger = getLogger(["zotlit", "zotero", "notify", "active-reader"]);

const READER_WINDOW_URL = "chrome://zotero/content/reader.xhtml";

type ReaderWindow = Window & { reader?: ReaderInstance };

function activeEvent(
  library: Library["Service"],
  reader: ReaderInstance,
): NotifyEventInput | undefined {
  const attachmentID = reader.itemID;
  if (typeof attachmentID !== "number") return undefined;
  const attachment = library.item(attachmentID);
  if (attachment === undefined) return undefined;
  const itemID = attachment.parentItemID;
  if (typeof itemID !== "number") return undefined;
  const selected =
    typeof attachment.libraryID === "number"
      ? currentSelection(library, reader, attachment.libraryID)
      : [];
  logger.debug("active reader changed", {
    itemID,
    attachmentID,
    selected: selected.length,
  });
  return { event: "reader/active", itemID, attachmentID, selected };
}

export const layerActiveReaderNotify = Layer.effectDiscard(
  Effect.gen(function* () {
    const { send } = yield* NotifySender;
    const windows = yield* ZoteroWindows;
    const notifier = yield* ZoteroNotifier;
    const library = yield* Library;
    const readers = yield* ReaderKit;
    const prefs = yield* CompanionPrefs;
    const run = yield* FiberSet.makeRuntime();
    const readerOfMain = (window: Window) =>
      readers.byTabID(
        (window as _ZoteroTypes.MainWindow).Zotero_Tabs.selectedID,
      );

    let lastActiveAttachment: number | null = null;
    const flush = (reader: ReaderInstance | undefined) => {
      if (!notifyEnabled(prefs)) return;
      if (!reader) {
        if (lastActiveAttachment === null) return;
        lastActiveAttachment = null;
        logger.debug("focused tab or window is no longer a reader");
        run(send({ event: "reader/inactive" }));
        return;
      }
      if (reader.itemID === lastActiveAttachment) return;
      if (typeof reader.itemID === "number")
        lastActiveAttachment = reader.itemID;
      const event = activeEvent(library, reader);
      if (event) run(send(event));
    };

    const id = yield* notifier.observe(
      ["tab"],
      "zotlit-notify-active-reader",
      (event, type, ids) => {
        const tabID = ids[0];
        if (type === "tab" && event === "select" && typeof tabID === "string")
          flush(readers.byTabID(tabID));
      },
    );
    let started = false;
    yield* windows.each("reader", (window: ReaderWindow) =>
      Effect.gen(function* () {
        yield* windows.listen(window, "activate", () => flush(window.reader));
        if (started) flush(window.reader);
      }),
    );
    yield* windows.each("main", (window) =>
      windows.listen(window, "activate", () => flush(readerOfMain(window))),
    );
    started = true;

    const focused: ReaderWindow | null =
      (yield* windows.focused) ?? (yield* windows.mostRecent);
    if (focused?.location.href === READER_WINDOW_URL) flush(focused.reader);
    else {
      const main = yield* windows.mostRecentMain;
      if (main !== null) flush(readerOfMain(main));
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => logger.debug("unregistered active-reader notifier")),
    );
    logger.debug("registered active-reader notifier", { id });
  }),
);
