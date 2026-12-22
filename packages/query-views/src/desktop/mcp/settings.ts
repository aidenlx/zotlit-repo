import { Effect, Layer, Schema, ScopedRef, Stream } from "effect";
import type { SettingDefinitionItem } from "obsidian";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingTabContext,
  SettingsKey,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { accessToken, copyToken, renewToken } from "./credentials.ts";

import { mcpPort, mcpUrl } from "#obsidian/item-query/mcp-settings.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

class ClipboardWriteFailed extends Schema.TaggedError<
  ClipboardWriteFailed,
  { readonly brand: unique symbol }
>()("ClipboardWriteFailed", { cause: Schema.Defect() }) {}

export const mcpEnabledChanges = PluginSettings.useSync((settings) =>
  settings.changes.pipe(
    Stream.map((current) => current["mcp.enabled"]),
    Stream.changes,
    Stream.drop(1),
  ),
);

export const layerLocalMcp = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* PluginSettings;
    const { app } = yield* PluginHost;
    const runs = yield* QueryService;
    const notifier = yield* Notifier;
    const listener = yield* ScopedRef.make((): unknown => undefined);
    yield* settings.changes.pipe(
      Stream.map((current) => ({
        enabled: current["mcp.enabled"],
        port: current["mcp.port"],
      })),
      Stream.changesWith(
        (a, b) => a.enabled === b.enabled && a.port === b.port,
      ),
      Stream.runForEach(
        Effect.fn("LocalMcp.configure")(function* ({ enabled, port }) {
          if (!enabled) return yield* ScopedRef.set(listener, Effect.void);
          const { localServer } = yield* Effect.promise(
            () => import("./server.ts"),
          );
          yield* ScopedRef.set(
            listener,
            Layer.build(
              localServer({
                port,
                token: () => accessToken(app.secretStorage),
                runs,
              }),
            ),
          ).pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                "The local MCP server did not start",
                error,
              ).pipe(
                Effect.andThen(settings.update({ "mcp.enabled": false })),
                Effect.andThen(
                  notifier.show(m.settings_mcp_failed({ port: String(port) })),
                ),
              ),
            ),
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
  const settings = tab.sync(PluginSettings);
  const enabled = () => tab.sync(settings.current)["mcp.enabled"];
  const copyRow = (
    row: { id: string; name: string; desc: string },
    copied: string,
    copy: (clipboard: Clipboard) => Promise<void>,
  ): SettingDefinitionItem<SettingsKey> => ({
    ...row,
    visible: enabled,
    render: (setting) => {
      setting.addButton((button) =>
        button.setButtonText(m.settings_mcp_copy()).onClick(() => {
          const { clipboard } = button.buttonEl.win.navigator;
          void tab.run(
            Effect.andThen(
              Effect.tryPromise({
                try: () => copy(clipboard),
                catch: (cause) => ClipboardWriteFailed.make({ cause }),
              }),
              Notifier.use((notifier) => notifier.show(copied)),
            ),
            m.settings_mcp_copy_failed(),
          );
        }),
      );
    },
  });
  return [
    {
      type: "page",
      id: "settings_page_mcp",
      name: m.settings_mcp_name(),
      desc: m.settings_mcp_desc(),
      items: [
        {
          id: "settings_mcp_enabled",
          name: m.settings_mcp_enabled_name(),
          desc: m.settings_mcp_enabled_desc(),
          control: { type: "toggle", key: "mcp.enabled" },
        },
        {
          id: "settings_mcp_port",
          name: m.settings_mcp_port_name(),
          desc: m.settings_mcp_port_desc(),
          control: {
            type: "number",
            key: "mcp.port",
            disabled: enabled,
            min: 1024,
            max: 65535,
            step: 1,
            validate: (value) =>
              Schema.is(mcpPort)(value)
                ? undefined
                : m.settings_mcp_port_error(),
          },
        },
        copyRow(
          {
            id: "settings_mcp_address",
            name: m.settings_mcp_address_name(),
            desc: mcpUrl(tab.sync(settings.current)["mcp.port"]),
          },
          m.settings_mcp_address_copied(),
          (clipboard) =>
            clipboard.writeText(mcpUrl(tab.sync(settings.current)["mcp.port"])),
        ),
        copyRow(
          {
            id: "settings_mcp_token",
            name: m.settings_mcp_token_name(),
            desc: m.settings_mcp_token_desc(),
          },
          m.settings_mcp_token_copied(),
          (clipboard) => copyToken(app.secretStorage, clipboard),
        ),
        {
          id: "settings_mcp_new_token",
          name: m.settings_mcp_new_token_name(),
          desc: m.settings_mcp_new_token_desc(),
          visible: enabled,
          render: (setting) => {
            setting.addButton((button) =>
              button
                .setButtonText(m.settings_mcp_new_token_action())
                .onClick(() => {
                  renewToken(app.secretStorage);
                  void tab.run(
                    Notifier.use((notifier) =>
                      notifier.show(m.settings_mcp_new_token_done()),
                    ),
                  );
                }),
            );
          },
        },
      ],
    },
  ];
}
