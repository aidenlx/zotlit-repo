import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import type { App, PluginManifest } from "obsidian";
import { Events } from "obsidian";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import type { ReaderApi } from "@zotlit/reader-api";
import { answerConnect, READER_API } from "@zotlit/reader-api";

import { readerPageItems } from "./settings-page.ts";

import { defaults } from "#__fixtures__/settings.ts";
import { readerHandshake } from "#obsidian/reader-connection/handshake.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";
import {
  readerStatusChanges,
  readerStatusCopy,
  readerStatusDetail,
} from "#obsidian/reader-connection/status.ts";

describe("reader settings", () => {
  it("opens annotation links in the ZotLit reader by default", () => {
    expect(defaults["reader.open-annotation-links"]).toBe(true);
  });

  it("offers the annotation link opening choice on the Reader page", () => {
    expect(
      readerPageItems(stubService<SettingTabContext>("SettingTabContext", {})),
    ).toContainEqual({
      id: "settings_reader_open_annotation_links",
      name: m.settings_reader_open_annotation_links_name(),
      desc: m.settings_reader_open_annotation_links_desc(),
      control: {
        type: "toggle",
        key: "reader.open-annotation-links",
      },
    });
  });
});

function readerApi(major: number): ReaderApi {
  return stubService<ReaderApi>("ReaderApi", {
    api: { major, minor: READER_API.minor },
    readerVersion: "2.0.0",
    addExtension: () => () => {},
    onClose: () => () => {},
    routeEmbeds: () => () => {},
    addSourceResolver: () => () => {},
  });
}

const statusPresentation = Effect.fnUntraced(function* (options: {
  readonly installed: boolean;
  readonly answer?: (events: Events) => void;
}) {
  const events = new Events();
  options.answer?.(events);
  const manifests: Record<string, PluginManifest> = options.installed
    ? { "zotlit-reader": stubService<PluginManifest>("PluginManifest", {}) }
    : {};
  const services = yield* Layer.build(
    Layer.merge(
      layerReaderConnection(readerHandshake({ workspace: events }, "zotlit")),
      Layer.succeed(
        ObsidianApp,
        stubService<App>("App", {
          plugins: stubService<App["plugins"]>("App.plugins", {
            plugins: {},
            manifests,
          }),
        }),
      ),
    ),
  );
  const head = yield* Stream.runHead(Stream.unwrap(readerStatusChanges)).pipe(
    Effect.provideContext(services),
  );
  const status = Option.getOrThrow(head);
  return {
    text: readerStatusDetail(status),
    action: readerStatusCopy(status).action,
  };
});

const answering =
  (major: number) =>
  (events: Events): void => {
    answerConnect(events, new Map([[major, readerApi(major)]]));
  };

it.effect(
  "asks to install ZotLit Reader when Obsidian lists no such plugin",
  () =>
    Effect.gen(function* () {
      const statusPresentationResult = yield* statusPresentation({
        installed: false,
      });
      expect(statusPresentationResult).toEqual({
        text: `${m.settings_reader_status_install()} ${m.settings_reader_status_fallback()}`,
        action: {
          label: m.settings_reader_status_install_action(),
          url: "obsidian://show-plugin?id=zotlit-reader",
        },
      });
    }),
);

it.effect("asks to turn on ZotLit Reader when it is installed but off", () =>
  Effect.gen(function* () {
    const statusPresentationResult = yield* statusPresentation({
      installed: true,
    });
    expect(statusPresentationResult).toMatchObject({
      text: `${m.settings_reader_status_turn_on()} ${m.settings_reader_status_fallback()}`,
      action: {
        label: m.settings_reader_status_turn_on_action(),
        url: "obsidian://show-plugin?id=zotlit-reader",
      },
    });
  }),
);

it.effect(
  "asks to update ZotLit Reader when the running Reader refuses ZotLit's contract",
  () =>
    Effect.gen(function* () {
      const statusPresentationResult = yield* statusPresentation({
        installed: true,
        answer: answering(READER_API.major - 1),
      });
      expect(statusPresentationResult).toMatchObject({
        text: `${m.settings_reader_status_update({ plugin: "ZotLit Reader" })} ${m.settings_reader_status_fallback()}`,
        action: {
          label: m.settings_reader_status_update_action(),
          url: "obsidian://show-plugin?id=zotlit-reader",
        },
      });
    }),
);

it.effect(
  "asks to update ZotLit when the running Reader offers only a newer contract",
  () =>
    Effect.gen(function* () {
      const statusPresentationResult = yield* statusPresentation({
        installed: true,
        answer: answering(READER_API.major + 1),
      });
      expect(statusPresentationResult).toMatchObject({
        text: `${m.settings_reader_status_update({ plugin: "ZotLit" })} ${m.settings_reader_status_fallback()}`,
        action: {
          label: m.settings_reader_status_update_action(),
          url: "obsidian://show-plugin?id=zotlit",
        },
      });
    }),
);

it.effect("says it is connected, with no action, once the Reader accepts", () =>
  Effect.gen(function* () {
    const statusPresentationResult = yield* statusPresentation({
      installed: true,
      answer: answering(READER_API.major),
    });
    expect(statusPresentationResult).toMatchObject({
      text: m.settings_reader_status_connected(),
      action: null,
    });
  }),
);
