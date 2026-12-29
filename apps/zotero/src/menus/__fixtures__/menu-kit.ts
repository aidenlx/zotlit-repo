import type { FluentMessage } from "#lib/l10n.ts";
import { Effect, Layer } from "effect";

import { layerClipboard } from "#kit/clipboard.ts";
import { layerDialogs } from "#kit/dialogs.ts";
import { layerCompanionHttpClient } from "#kit/http.ts";
import { L10n } from "#kit/l10n.ts";
import { layerLauncher } from "#kit/launcher.ts";
import { layerLibrary } from "#kit/library.ts";
import { layerMenus } from "#kit/menus.ts";
import { layerReaderKit } from "#kit/reader.ts";

export const layerMenuKit = Layer.mergeAll(
  layerMenus,
  layerLibrary,
  layerReaderKit,
  layerLauncher,
  layerClipboard,
  layerDialogs,
  layerCompanionHttpClient,
  Layer.succeed(L10n, {
    formatValue: Effect.fnUntraced(function* ({ id }: FluentMessage) {
      return yield* Effect.succeed(id);
    }),
  }),
);
