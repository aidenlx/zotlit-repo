import { describe, expect, it } from "vitest";

import { PLATFORM_MODULES, RUNTIMES } from "./runtime-table.ts";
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
      ]),
    ).toEqual(new Set(HOST_MODULES));
  });

  it("gives the desktop renderer every module of the Mobile renderer", () => {
    expect(RUNTIMES.desktopRenderer.modules).toEqual(
      expect.arrayContaining([...RUNTIMES.mobileRenderer.modules]),
    );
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

  it("gives the desktop Worker no module of the Obsidian renderer", () => {
    expect(
      RUNTIMES.desktopWorker.modules.filter((name) =>
        (RUNTIMES.mobileRenderer.modules as readonly string[]).includes(name),
      ),
    ).toEqual([]);
  });
});
