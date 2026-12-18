import { Effect, Layer, Schema, ScopedRef, Stream } from "effect";
import type { SettingDefinitionItem } from "obsidian";
import { Platform } from "obsidian";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingTabContext,
  SettingsKey,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { credential, rotate, tokenControl } from "./credentials.ts";

import { mcpPort } from "#obsidian/item-query/mcp-settings.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

export const mcpChanges = PluginSettings.use((settings) =>
  Effect.succeed(
    settings.changes.pipe(
      Stream.map((s) => ({
        enabled: s["mcp.enabled"],
        port: s["mcp.port"],
        id: s["mcp.secret-id"],
      })),
      Stream.changesWith(
        (a, b) => a.enabled === b.enabled && a.port === b.port && a.id === b.id,
      ),
    ),
  ),
);

export const layerLocalMcp = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!Platform.isDesktopApp) return;
    const settings = yield* PluginSettings;
    const { app } = yield* PluginHost;
    const runs = yield* QueryService;
    const notice = yield* Notifier;
    const listener = yield* ScopedRef.make(() => undefined as void);
    const changes = yield* mcpChanges;
    yield* changes.pipe(
      Stream.runForEach(
        Effect.fn("LocalMcp.configure")(function* ({ enabled, port, id }) {
          yield* ScopedRef.set(listener, Effect.void);
          if (!enabled) return;
          const access = credential(app.secretStorage, id);
          if (access._tag === "None") {
            yield* settings.update(rotate(app.secretStorage, id));
            return;
          }
          const { localServer } = yield* Effect.promise(
            () => import("./server.ts"),
          );
          yield* ScopedRef.set(
            listener,
            Layer.build(localServer(port, access.value, runs)).pipe(
              Effect.asVoid,
            ),
          ).pipe(
            Effect.catch(function () {
              return settings
                .update({ "mcp.enabled": false })
                .pipe(
                  Effect.andThen(
                    notice.show(m.settings_mcp_failed({ port: String(port) })),
                  ),
                );
            }),
          );
        }),
      ),
      Effect.forkScoped,
    );
  }),
);

export function mcpPage({
  tab,
  app,
}: SettingTabContext): SettingDefinitionItem<SettingsKey>[] {
  if (!Platform.isDesktopApp) return [];
  const settings = tab.sync(PluginSettings);
  const values = tab.sync(settings.current);
  const id = values["mcp.secret-id"];
  const access = credential(app.secretStorage, id);
  return [
    {
      type: "page",
      id: "settings_page_mcp",
      name: m.settings_mcp_name(),
      desc: m.settings_mcp_desc(),
      items: [
        {
          id: "settings_mcp_enable",
          name: m.settings_mcp_enable(),
          control: { type: "toggle", key: "mcp.enabled" },
        },
        {
          id: "settings_mcp_port",
          name: m.settings_mcp_port(),
          visible: () => !values["mcp.enabled"],
          control: {
            type: "number",
            key: "mcp.port",
            min: 1024,
            max: 65535,
            step: 1,
            validate: (v) =>
              Schema.is(mcpPort)(v) ? undefined : m.settings_mcp_port_error(),
          },
        },
        {
          id: "settings_mcp_address",
          name: m.settings_mcp_address(),
          desc: `http://127.0.0.1:${values["mcp.port"]}/mcp`,
          render: () => {},
        },
        {
          id: "settings_mcp_token",
          name: m.settings_mcp_token(),
          visible: () => values["mcp.enabled"] && access._tag === "Some",
          render: (setting) => {
            if (access._tag === "Some") tokenControl(setting, access.value);
          },
        },
        {
          id: "settings_mcp_new",
          name: m.settings_mcp_new(),
          desc: m.settings_mcp_new_desc(),
          visible: () => values["mcp.enabled"],
          action: () =>
            void tab.run(settings.update(rotate(app.secretStorage, id))),
        },
      ],
    },
  ];
}
