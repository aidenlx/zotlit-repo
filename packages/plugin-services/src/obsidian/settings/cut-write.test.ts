import { it } from "@effect/vitest";
import { Context, Effect, Layer, Scope } from "effect";
import { describe, expect } from "vitest";

import { platformSettings } from "#__fixtures__/platform-settings.ts";
import { pluginFolder } from "#__fixtures__/plugin-folder.ts";
import {
  layerPluginSettings,
  PluginSettings,
} from "#obsidian/settings/service.ts";

type Session = ReturnType<ReturnType<typeof pluginFolder>["session"]>;

const saved = JSON.stringify(
  { __VERSION__: 11, "server.hostname": "before" },
  undefined,
  2,
);

// A reload ends the window without a close, so nothing closes this scope.
const startWindow = Effect.fnUntraced(function* (plugin: Session) {
  const scope = yield* Scope.make();
  const context = yield* Layer.buildWithScope(
    layerPluginSettings(plugin, { definition: platformSettings }),
    scope,
  );
  return Context.get(context, PluginSettings);
});

describe("a reload that cuts the save of data.json", () => {
  it.effect.each([
    { keep: 0, left: "empty" },
    { keep: 20, left: "partial" },
  ])(
    "leaves settings that the next start reads when data.json is $left",
    ({ keep }) =>
      Effect.gen(function* () {
        const folder = pluginFolder({ "data.json": saved });
        const first = yield* startWindow(folder.session());
        const stopped = folder.cutNextWrite("data.json", keep);
        yield* first.update({ "server.hostname": "after" });
        yield* Effect.forkDetach(first.flush);
        yield* Effect.promise(() => stopped);
        expect(
          () => JSON.parse(folder.files.get("data.json")!) as unknown,
        ).toThrow(SyntaxError);

        const next = yield* startWindow(folder.session());
        expect({
          hostname: (yield* next.current)["server.hostname"],
          origin: yield* next.hydrationOrigin,
        }).toEqual({
          hostname: expect.stringMatching(/^(?:before|after)$/) as unknown,
          origin: "current",
        });
      }),
  );
});
