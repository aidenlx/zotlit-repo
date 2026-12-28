import { Effect, FiberSet, Layer } from "effect";

import type { NotifyEventInput } from "./send.ts";
import { NotifySender } from "./send.ts";
import { currentSelection, notifyEnabled } from "./shared.ts";

import { ZoteroNotifier } from "#kit/notifier.ts";
import { ZoteroWindows } from "#kit/windows.ts";
import { logger as appLogger } from "#lib/logger.ts";

const logger = appLogger.getChild(["notify", "active-reader"]);

const READER_WINDOW_URL = "chrome://zotero/content/reader.xhtml";

type ReaderWindow = Window & { reader?: _ZoteroTypes.ReaderInstance };

const readerOfMain = (window: Window) =>
  Zotero.Reader.getByTabID(
    (window as _ZoteroTypes.MainWindow).Zotero_Tabs.selectedID,
  );

function activeEvent(
  reader: _ZoteroTypes.ReaderInstance,
): NotifyEventInput | undefined {
  const attachmentID = reader.itemID;
  if (typeof attachmentID !== "number") return undefined;
  const attachment = Zotero.Items.get(attachmentID);
  if (attachment === false) return undefined;
  const itemID = attachment.parentItemID;
  if (typeof itemID !== "number") return undefined;
  const selected =
    typeof attachment.libraryID === "number"
      ? currentSelection(reader, attachment.libraryID)
      : [];
  logger.debug("active reader changed", {
    itemID,
    attachmentID,
    selected: selected.length,
  });
  return { event: "reader/active", itemID, attachmentID, selected };
}

/** Tells Obsidian which reader the researcher looks at: a tab, a reader window, or none. */
export const layerActiveReaderNotify = Layer.effectDiscard(
  Effect.gen(function* () {
    const { send } = yield* NotifySender;
    const windows = yield* ZoteroWindows;
    const notifier = yield* ZoteroNotifier;
    const run = yield* FiberSet.makeRuntime();

    let lastActiveAttachment: number | null = null;
    const flush = (reader: _ZoteroTypes.ReaderInstance | undefined) => {
      if (!notifyEnabled()) return;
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
      const event = activeEvent(reader);
      if (event) run(send(event));
    };

    yield* notifier.observe(
      ["tab"],
      "zotlit-notify-active-reader",
      (event, type, ids) => {
        const tabID = ids[0];
        if (type === "tab" && event === "select" && typeof tabID === "string")
          flush(Zotero.Reader.getByTabID(tabID));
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
      const main = Zotero.getMainWindow();
      if (main !== null) flush(readerOfMain(main));
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => logger.debug("unregistered active-reader notifier")),
    );
    logger.debug("registered active-reader notifier");
  }),
);
