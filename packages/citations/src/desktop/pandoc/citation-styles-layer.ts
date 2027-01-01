import { Effect, FileSystem, Layer, Option } from "effect";

import { revealSetting } from "@zotlit/obsidian-kit/open-settings.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import {
  resolvedChanged,
  ZoteroPref,
} from "@zotlit/plugin-services/core/zotero-pref/service.ts";

import { InstalledStyleCache } from "./styles.ts";

import { CitationStyles } from "#obsidian/pandoc/citation-styles.ts";

export const layerInstalledCitationStyles = Layer.effect(
  CitationStyles,
  Effect.gen(function* () {
    const host = yield* PluginHost;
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
      choose: Option.some(() =>
        revealSetting(
          host.app,
          host.manifest.id,
          "settings_citation_references_style",
        ),
      ),
    });
  }),
);
