import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { it } from "node:test";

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
      .map((name) => import(`./${name}`) as Promise<{ default?: unknown }>),
  );
  const plugins = modules.map((module) => module.default).filter(isLintPlugin);
  assert.ok(plugins.length > 20);
  assertRuleDescriptions(plugins);
});
