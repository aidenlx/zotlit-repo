import assert from "node:assert/strict";
import { it } from "node:test";
import type { ViteUserConfigExport } from "vitest/config";

import { defineConfig } from "./vitest.base.ts";

const testOptions = async (config: ViteUserConfigExport) =>
  (await defineConfig(config)({ command: "serve", mode: "test" })).test ?? {};

it("adds the lists and the env of a config to the defaults, and takes its single values", async () => {
  const defaults = await testOptions({});
  const own = await testOptions({
    test: {
      globalSetup: ["own-setup.ts"],
      reporters: ["json"],
      exclude: ["own/**"],
      env: { OWN: "1" },
      testTimeout: 0,
    },
  });
  assert.ok(defaults.env?.TZ);
  assert.deepEqual(own, {
    ...defaults,
    globalSetup: [defaults.globalSetup, "own-setup.ts"].flat(),
    reporters: [defaults.reporters, "json"].flat(),
    exclude: [defaults.exclude, "own/**"].flat(),
    env: { ...defaults.env, OWN: "1" },
    testTimeout: 0,
  });
});

it("reads a config from a promise and from an async function", async () => {
  const config = { test: { name: "own" } };
  const expected = await testOptions(config);
  assert.equal(expected.name, "own");
  assert.deepEqual(await testOptions(Promise.resolve(config)), expected);
  assert.deepEqual(await testOptions(async () => config), expected);
});
