import { it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { describe, expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { layerPluginSettings, PluginSettings } from "./service.ts";

import { platformSettings } from "#__fixtures__/platform-settings.ts";
import { pluginFolder } from "#__fixtures__/plugin-folder.ts";

const saved = JSON.stringify(
  { __VERSION__: 11, "server.hostname": "before" },
  undefined,
  2,
);
const denied = () => new Error("EACCES: permission denied");
const notice = m.notice_settings_save_failed({ plugin: "ZotLit" });

const start = Effect.fnUntraced(function* (
  folder: ReturnType<typeof pluginFolder>,
) {
  const notifier = testNotifier();
  const context = yield* Layer.build(
    layerPluginSettings(folder.session(), {
      definition: platformSettings,
    }).pipe(Layer.provide(notifier.layer)),
  );
  const settings = Context.get(context, PluginSettings);
  const save = Effect.fnUntraced(function* (hostname: string) {
    yield* settings.update({ "server.hostname": hostname });
    return yield* Effect.exit(settings.flush);
  });
  return { settings, save, notices: notifier.notices };
});

describe("a save of the settings that fails", () => {
  it.effect(
    "keeps each change in memory and shows one notice for a run of failed saves",
    () =>
      Effect.gen(function* () {
        const folder = pluginFolder({ "data.json": saved });
        const { settings, save, notices } = yield* start(folder);

        folder.failNextWrite("data.json.bak", denied());
        const first = yield* save("first");
        folder.failNextWrite("data.json.bak", denied());
        const second = yield* save("second");

        expect({
          failed: [first._tag, second._tag],
          hostname: (yield* settings.current)["server.hostname"],
          notices: notices.map((shown) => shown.messages),
          stored: folder.files.get("data.json"),
        }).toEqual({
          failed: ["Failure", "Failure"],
          hostname: "second",
          notices: [[notice]],
          stored: saved,
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows the notice again when a save fails after a save that succeeds",
    () =>
      Effect.gen(function* () {
        const folder = pluginFolder({ "data.json": saved });
        const { save, notices } = yield* start(folder);

        folder.failNextWrite("data.json", denied());
        yield* save("first");
        const succeeded = yield* save("second");
        folder.failNextWrite("data.json.bak", denied());
        yield* save("third");

        expect({
          succeeded: succeeded._tag,
          notices: notices.map((shown) => shown.messages),
        }).toEqual({ succeeded: "Success", notices: [[notice], [notice]] });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses to replace data.json that could not be read, with one notice",
    () =>
      Effect.gen(function* () {
        const folder = pluginFolder({ "data.json": saved });
        folder.failNextRead("data.json", denied());
        const { settings, save, notices } = yield* start(folder);

        const first = yield* save("first");
        const second = yield* save("second");

        expect({
          failed: [first._tag, second._tag],
          hostname: (yield* settings.current)["server.hostname"],
          notices: notices.map((shown) => shown.messages),
          stored: folder.files.get("data.json"),
        }).toEqual({
          failed: ["Failure", "Failure"],
          hostname: "second",
          notices: [[notice]],
          stored: saved,
        });
      }).pipe(Effect.scoped),
  );
});
