import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";

// oxlint-plugin-code.ts holds the plugin list and overrides of plugin code; it defines no rule.
const plugins = readdirSync(import.meta.dirname).filter(
  (name) =>
    name.startsWith("oxlint-plugin-") &&
    name.endsWith(".ts") &&
    !name.endsWith(".test.ts") &&
    name !== "oxlint-plugin-code.ts",
);

test("each rule of each lint plugin states what it rejects in meta.docs.description", async () => {
  const missing: string[] = [];
  for (const name of plugins) {
    const plugin = (
      (await import(`./${name}`)) as {
        default: {
          meta: { name: string };
          rules: Record<string, { meta?: { docs?: { description?: string } } }>;
        };
      }
    ).default;
    for (const [rule, { meta }] of Object.entries(plugin.rules))
      if (!meta?.docs?.description?.trim())
        missing.push(`${name}: ${plugin.meta.name}/${rule}`);
  }
  assert.deepEqual(
    missing,
    [],
    "Give each of these rules a meta.docs.description that states what it rejects (policies/lint-plugins.md).",
  );
  assert.ok(plugins.length > 20);
});
