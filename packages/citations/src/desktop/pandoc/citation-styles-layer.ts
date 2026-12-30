import { Effect, FileSystem, Layer } from "effect";

import {
  resolvedChanged,
  ZoteroPref,
} from "@zotlit/plugin-services/core/zotero-pref/service.ts";

import { InstalledStyleCache } from "./styles.ts";

import { CitationStyles } from "#obsidian/pandoc/citation-styles.ts";

export const layerInstalledCitationStyles = Layer.effect(
  CitationStyles,
  Effect.gen(function* () {
    const pref = yield* ZoteroPref;
    const fileSystem = yield* FileSystem.FileSystem;
    const styles = new InstalledStyleCache();
    return CitationStyles.of({
      resolve: Effect.fn("CitationStyles.resolve")(function* (request) {
        const { dataDir } = yield* pref.current;
        return yield* styles
          .resolve(dataDir, request)
          .pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
      }),
      changes: resolvedChanged(pref),
    });
  }),
);
