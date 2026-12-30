import { describe, expect, it } from "vitest";

import {
  COMMAND_MODULES,
  PLATFORM_MODULES,
  RUNTIMES,
} from "./runtime-table.ts";
import { PUBLISHED_PLUGINS } from "./shell/plugins.ts";
import { HOST_MODULES } from "./shell/templates/scripts/build.mjs";

describe("RUNTIMES", () => {
  it("names the same host modules as the shell build leaves external", () => {
    const platform = Object.entries(PLATFORM_MODULES)
      .filter(([, capability]) => capability !== "node")
      .map(([name]) => name);
    expect(
      new Set([
        ...platform,
        ...RUNTIMES.mobileRenderer.modules,
        ...RUNTIMES.desktopWorker.modules,
        ...COMMAND_MODULES,
      ]),
    ).toEqual(new Set(HOST_MODULES));
  });

  it("lets the Reader and Resource Pack load on the Obsidian Mobile renderer", () => {
    for (const plugin of [
      PUBLISHED_PLUGINS.reader,
      PUBLISHED_PLUGINS.resources,
    ])
      expect(RUNTIMES.mobileRenderer.modules).toEqual(
        expect.arrayContaining([...plugin.runtime.modules]),
      );
  });
});
