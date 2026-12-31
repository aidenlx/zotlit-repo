import type {
  ProfileDialogHost,
  ProfileDialogServices,
} from "#obsidian/profile/dialogs.ts";
import { Effect, Layer } from "effect";
import type { App } from "obsidian";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { chooseAndShareProfile, importProfileDialog } from "./dialogs.ts";

export const layerProfileActions = (
  hostOf: (app: App) => ProfileDialogHost,
): Layer.Layer<never, never, PluginHost | ProfileDialogServices> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const plugin = yield* PluginHost;
      const bridge = yield* scopedBridge;
      const context = yield* Effect.context<ProfileDialogServices>();
      const host = hostOf(plugin.app);
      yield* plugin.addCommand({
        id: "import-profile",
        name: m.command_import_profile_name(),
        callback: () =>
          bridge.runAndForget(
            Effect.provideContext(importProfileDialog(host), context),
          ),
      });
      yield* plugin.addCommand({
        id: "share-profile",
        name: m.command_share_profile_name(),
        callback: () =>
          bridge.runAndForget(
            Effect.provideContext(chooseAndShareProfile(host), context),
          ),
      });
    }),
  );
