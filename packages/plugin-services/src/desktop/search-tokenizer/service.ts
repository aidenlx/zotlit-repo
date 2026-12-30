import type { PackLibraryDevice } from "#desktop/managed-binary/pack-library.ts";
import { Context, Effect, Layer } from "effect";
import { DatabaseSync } from "node:sqlite";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { acceptedTokenizerVersion } from "@zotlit/resource-pack/pins.ts";
import type { SearchTokenizerFile } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { loadSearchTokenizer } from "@zotlit/zotero-reads/desktop/search-tokenizer.ts";

import {
  desktopDevice,
  makePackLibrary,
} from "#desktop/managed-binary/pack-library.ts";

export type SearchTokenizerStatus =
  | { readonly kind: "ready"; readonly file: SearchTokenizerFile }
  | { readonly kind: "unsupported-platform"; readonly platform: string }
  | { readonly kind: "failed"; readonly detail: string };

export class SearchTokenizer extends Context.Service<
  SearchTokenizer,
  {
    readonly status: Effect.Effect<SearchTokenizerStatus>;
  }
>()("zotlit/search-tokenizer/SearchTokenizer") {}

const SUFFIX: Readonly<Record<string, string>> = {
  darwin: "dylib",
  linux: "so",
  win32: "dll",
};

function probeLoad(library: string): void {
  using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  loadSearchTokenizer(sqlite, library);
}

export const makeSearchTokenizer = Effect.fn("SearchTokenizer.make")(function* (
  device: PackLibraryDevice,
) {
  const opened = yield* makePackLibrary(device, {
    name: "search-tokenizer",
    label: "Search Tokenizer",
    suffix: SUFFIX[device.platform],
    load: probeLoad,
  });
  return SearchTokenizer.of({
    status: opened.pipe(
      Effect.map((opening): SearchTokenizerStatus => {
        switch (opening.kind) {
          case "ready":
            return {
              kind: "ready",
              file: {
                library: opening.library,
                version: acceptedTokenizerVersion(opening.entry),
              },
            };
          case "unsupported-platform":
            return opening;
          case "unwritable":
            return {
              kind: "failed",
              detail: m.settings_search_tokenizer_unwritable(opening),
            };
          case "refused":
            return {
              kind: "failed",
              detail: m.settings_search_tokenizer_refused(opening),
            };
          case "pack-damaged":
            return { kind: "failed", detail: opening.error };
        }
      }),
      Effect.withSpan("SearchTokenizer.status"),
    ),
  });
});

export const layerSearchTokenizer = Layer.effect(
  SearchTokenizer,
  Effect.suspend(() => makeSearchTokenizer(desktopDevice())),
);
