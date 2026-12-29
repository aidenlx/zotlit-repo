import type { Clipboard } from "#kit/clipboard.ts";
import { Effect, Layer } from "effect";

import { withLogCategory } from "@zotlit/shared/logging";

import { annotationTarget } from "./annotation-target.ts";
import { commandRunner } from "./command.ts";
import { copyObjectKeys } from "./copy-key.ts";
import { ObsidianLinks } from "./obsidian.ts";
import { readerAttachment } from "./reader-attachment.ts";

import { Library } from "#kit/library.ts";
import { ReaderKit } from "#kit/reader.ts";
import { requireMessage } from "#lib/l10n.ts";

export const layerReaderAnnotationMenu = Layer.effectDiscard(
  Effect.gen(function* () {
    const readers = yield* ReaderKit;
    const library = yield* Library;
    const links = yield* ObsidianLinks;
    const run = yield* commandRunner<Clipboard | Library>();

    yield* Effect.logDebug("registering reader-annot menu");
    const exploreLabel = yield* Effect.promise(() =>
      requireMessage("zotlit-menu-reader-annot-explore"),
    );
    const copyLabel = yield* Effect.promise(() =>
      requireMessage("zotlit-menu-reader-annot-copy-key"),
    );
    yield* readers.onMenu(
      "createAnnotationContextMenu",
      ({ reader, params, append }) => {
        const target = annotationTarget(params);
        if (target !== undefined)
          append({
            label: exploreLabel,
            onCommand() {
              const item = readerAttachment(library, reader)?.topLevelItem;
              if (item) run(links.explore(item, target));
            },
          });
        append({
          label: copyLabel,
          onCommand() {
            const item = readerAttachment(library, reader)?.topLevelItem;
            if (item)
              run(
                copyObjectKeys(
                  // `params.ids.map` gives an array of the reader frame, which refuses our objects.
                  Array.from(params.ids, (key) => ({
                    key,
                    libraryID: item.libraryID,
                  })),
                ),
              );
          },
        });
      },
    );
    yield* Effect.logDebug("registered reader-annot menu");
  }).pipe(withLogCategory("menus", "reader-annot")),
);
