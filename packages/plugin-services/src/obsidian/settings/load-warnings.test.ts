import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe, expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";

import { layerPluginSettings } from "./service.ts";

import { platformSettings } from "#__fixtures__/platform-settings.ts";
import { pluginFolder } from "#__fixtures__/plugin-folder.ts";

const warningOf = Effect.fnUntraced(function* (data: unknown) {
  using logs = captureLogRecords("warning");
  const folder = pluginFolder({ "data.json": JSON.stringify(data) });
  yield* Layer.build(
    layerPluginSettings(folder.session(), {
      definition: platformSettings,
    }).pipe(Layer.provide(testNotifier().layer)),
  );
  return logs.records.map(({ text, properties }) => ({ text, properties }));
});

describe("the warning of a settings load that falls back to defaults", () => {
  it.effect("gives the version of data from a newer ZotLit", () =>
    Effect.gen(function* () {
      const warnings = yield* warningOf({ __VERSION__: 99 });
      expect(warnings).toEqual([
        {
          text: "data version is newer than supported; falling back to defaults",
          properties: { version: 99, supported: 11 },
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives the reason that the data is malformed", () =>
    Effect.gen(function* () {
      const warnings = yield* warningOf("not an object");
      expect(warnings).toEqual([
        {
          text: "malformed data on disk; falling back to defaults",
          properties: { reason: "data is not a plain object" },
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives the keys of the invalid values", () =>
    Effect.gen(function* () {
      const warnings = yield* warningOf({
        __VERSION__: 11,
        "server.enabled": "yes",
        "log.to-file": "no",
      });
      expect(warnings).toEqual([
        {
          text: "invalid values in v11 data; using their defaults until each key is updated or reset",
          properties: { keys: ["server.enabled", "log.to-file"] },
        },
      ]);
    }).pipe(Effect.scoped),
  );
});
