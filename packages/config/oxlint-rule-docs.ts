import assert from "node:assert/strict";

export interface LintPlugin {
  readonly meta: { readonly name: string };
  readonly rules: Readonly<
    Record<string, { readonly meta?: { docs?: { description?: string } } }>
  >;
}

export function isLintPlugin(value: unknown): value is LintPlugin {
  return (
    typeof value === "object" &&
    value !== null &&
    "rules" in value &&
    typeof value.rules === "object"
  );
}

export function assertRuleDescriptions(plugins: readonly LintPlugin[]): void {
  const missing = plugins.flatMap(({ meta, rules }) =>
    Object.entries(rules)
      .filter(([, rule]) => !rule.meta?.docs?.description?.trim())
      .map(([rule]) => `${meta.name}/${rule}`),
  );
  assert.deepEqual(
    missing,
    [],
    "Give each of these rules a meta.docs.description that states what it rejects.",
  );
}
