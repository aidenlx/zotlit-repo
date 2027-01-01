import { Effect, Queue, Stream } from "effect";
import type { App } from "obsidian";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { obsidianListener } from "@zotlit/obsidian-kit/obsidian-event-source.ts";
import { openPluginSource } from "@zotlit/obsidian-kit/open-plugin-source.ts";
import type { ZotlitPluginId } from "@zotlit/obsidian-kit/plugin-page.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { ReaderConnectionState } from "./service.ts";
import { ReaderConnection } from "./service.ts";

export const READER_PLUGIN_ID = "zotlit-reader";

export type ReaderStatus =
  | "connected"
  | "install"
  | "turn-on"
  | "update-reader"
  | "update-zotlit";

export type ReaderStatusAction =
  | { readonly kind: "turn-on-reader"; readonly label: string }
  | {
      readonly kind: "open-plugin";
      readonly label: string;
      readonly plugin: ZotlitPluginId;
    };

export interface ReaderStatusCopy {
  readonly text: string;
  readonly action: ReaderStatusAction | null;
}

export const readerInstalled = (app: App): boolean =>
  READER_PLUGIN_ID in app.plugins.manifests;

export function readerStatus(
  state: Exclude<ReaderConnectionState, { status: "connected" }>,
  installed: boolean,
): Exclude<ReaderStatus, "connected">;
export function readerStatus(
  state: ReaderConnectionState,
  installed: boolean,
): ReaderStatus;
export function readerStatus(
  state: ReaderConnectionState,
  installed: boolean,
): ReaderStatus {
  switch (state.status) {
    case "connected":
      return "connected";
    case "incompatible":
      return state.reason.outdated === "client"
        ? "update-zotlit"
        : "update-reader";
    case "absent":
      return installed ? "turn-on" : "install";
  }
}

export function readerStatusCopy(status: ReaderStatus): ReaderStatusCopy {
  switch (status) {
    case "connected":
      return { text: m.settings_reader_status_connected(), action: null };
    case "install":
      return {
        text: m.settings_reader_status_install(),
        action: {
          kind: "open-plugin",
          label: m.settings_reader_status_install_action(),
          plugin: READER_PLUGIN_ID,
        },
      };
    case "turn-on":
      return {
        text: m.settings_reader_status_turn_on(),
        action: {
          kind: "turn-on-reader",
          label: m.settings_reader_status_turn_on_action(),
        },
      };
    case "update-reader":
      return {
        text: m.settings_reader_status_update({ plugin: "ZotLit Reader" }),
        action: {
          kind: "open-plugin",
          label: m.settings_reader_status_update_action(),
          plugin: READER_PLUGIN_ID,
        },
      };
    case "update-zotlit":
      return {
        text: m.settings_reader_status_update({ plugin: "ZotLit" }),
        action: {
          kind: "open-plugin",
          label: m.settings_reader_status_update_action(),
          plugin: "zotlit",
        },
      };
  }
}

export function readerStatusDetail(status: ReaderStatus): string {
  const copy = readerStatusCopy(status);
  return copy.action
    ? `${copy.text} ${m.settings_reader_status_fallback()}`
    : copy.text;
}

const turnOnReader = Effect.fn("ReaderConnection.turnOnReader")(function* (
  app: App,
) {
  const on = yield* Effect.promise(() =>
    app.plugins.enablePluginAndSave(READER_PLUGIN_ID),
  );
  if (!on) yield* Effect.logWarning("Obsidian did not turn on ZotLit Reader");
}, withLogCategory("reader-connection"));

export const runReaderAction = (
  app: App,
  action: ReaderStatusAction,
): Effect.Effect<void> =>
  action.kind === "turn-on-reader"
    ? turnOnReader(app)
    : Effect.sync(() => openPluginSource(app, action.plugin));

const readerInstalledChanges = (app: App) =>
  Stream.callback<void>((queue) => {
    let seen = readerInstalled(app);
    return obsidianListener(app.plugins, "changed", () => {
      const installed = readerInstalled(app);
      if (installed === seen) return;
      seen = installed;
      Queue.offerUnsafe(queue, undefined);
    });
  });

export const readerStatusChanges: Effect.Effect<
  Stream.Stream<ReaderStatus>,
  never,
  ReaderConnection | ObsidianApp
> = Effect.gen(function* () {
  const connection = yield* ReaderConnection;
  const app = yield* ObsidianApp;
  return Stream.merge(
    connection.changes,
    Stream.mapEffect(readerInstalledChanges(app), () => connection.current),
  ).pipe(Stream.map((state) => readerStatus(state, readerInstalled(app))));
});
