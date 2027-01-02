import type { FluentMessage } from "#lib/l10n.ts";
import { Effect, Layer } from "effect";

import { layerClipboard } from "#kit/clipboard.ts";
import { layerDialogs } from "#kit/dialogs.ts";
import { ZoteroEnv } from "#kit/env.ts";
import { layerZoteroFiles } from "#kit/files.ts";
import { layerCompanionHttpClient } from "#kit/http.ts";
import { L10n } from "#kit/l10n.ts";
import { layerLauncher } from "#kit/launcher.ts";
import { layerLibrary } from "#kit/library.ts";
import { layerMenus } from "#kit/menus.ts";
import { layerZoteroPrefs } from "#kit/prefs.ts";
import { layerProgressNotice } from "#kit/progress-notice.ts";
import { layerReaderKit } from "#kit/reader.ts";
import { layerCompanionPrefs } from "#prefs/index.ts";

export const layerMenuKit = Layer.mergeAll(
  layerMenus,
  layerLibrary,
  layerReaderKit,
  layerLauncher,
  layerClipboard,
  layerDialogs,
  layerCompanionHttpClient,
  layerProgressNotice,
  layerZoteroFiles,
  layerZoteroPrefs,
  layerCompanionPrefs.pipe(Layer.provide(layerZoteroPrefs)),
  Layer.succeed(ZoteroEnv, {
    profileDir: "/profile",
    dataDir: "/data",
    locale: "en-US",
    hostName: Effect.succeed("host"),
  }),
  Layer.succeed(L10n, {
    formatValue: Effect.fnUntraced(function* ({ id }: FluentMessage) {
      return yield* Effect.succeed(id);
    }),
  }),
);
