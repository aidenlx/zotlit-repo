import { Effect, Layer } from "effect";

import { withLogCategory } from "@zotlit/shared/logging";

import { commandRunner } from "./command.ts";
import { ObsidianLinks } from "./obsidian.ts";
import { readerAttachment } from "./reader-attachment.ts";

import { Library } from "#kit/library.ts";
import { ReaderKit } from "#kit/reader.ts";
import { requireMessage } from "#lib/l10n.ts";

export const layerReaderPageMenu = Layer.effectDiscard(
  Effect.gen(function* () {
    const readers = yield* ReaderKit;
    const library = yield* Library;
    const links = yield* ObsidianLinks;
    const run = yield* commandRunner();

    yield* Effect.logDebug("registering reader-page menu");
    const [label, openPdfLabel] = yield* Effect.promise(() =>
      Promise.all([
        requireMessage("zotlit-menu-reader-page-open"),
        requireMessage("zotlit-menu-reader-page-open-pdf"),
      ]),
    );
    yield* readers.onMenu("createViewContextMenu", ({ reader, append }) => {
      const attachment = readerAttachment(library, reader);
      const item = attachment?.topLevelItem;
      if (item?.isRegularItem())
        append({
          label,
          onCommand() {
            run(links.open("open", item));
          },
        });
      if (attachment?.isPDFAttachment())
        append({
          label: openPdfLabel,
          onCommand() {
            run(links.openAttachment(attachment));
          },
        });
    });
    yield* Effect.logDebug("registered reader-page menu");
  }).pipe(withLogCategory("menus", "reader-page")),
);
