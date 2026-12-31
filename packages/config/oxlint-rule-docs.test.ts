import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { it } from "vitest";

import { assertRuleDescriptions, isLintPlugin } from "./oxlint-rule-docs.ts";

it("each rule of each lint plugin states what it rejects in meta.docs.description", async () => {
  const modules = await Promise.all(
    readdirSync(import.meta.dirname)
      .filter(
        (name) =>
          name.startsWith("oxlint-plugin-") &&
          name.endsWith(".ts") &&
          !name.endsWith(".test.ts"),
      )
      .map(
        (name) =>
          import(/* @vite-ignore */ `./${name}`) as Promise<{
            default?: unknown;
          }>,
      ),
  );
  const exported = modules
    .map((module) => module.default)
    .filter((plugin) => plugin !== undefined);
  const plugins = exported.filter(isLintPlugin);
  assert.ok(plugins.length > 0);
  assert.equal(plugins.length, exported.length);
  assertRuleDescriptions(plugins);
});
