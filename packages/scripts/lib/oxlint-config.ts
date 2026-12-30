import type { OxlintConfig, OxlintOverride } from "oxlint";

import { testRules } from "@zotlit/config/oxlint-test-rules";
import { regex } from "@zotlit/config/regex";
import { layersOf } from "@zotlit/config/restrict-imports";

export const testRule: RegExp = regex("^zotlit-(?:effect-)?tests/");

/** Reports each entry for a test rule that is not an entry of testRules, and each entry of `required` that the config does not have. */
export function testRuleConfigErrors(
  config: OxlintConfig,
  required: readonly OxlintOverride[] = testRules.base,
): string[] {
  const layers = layersOf(config);
  const entries = new Set<unknown>(Object.values(testRules).flat());
  const overrides = layers.flatMap((layer) => layer.overrides ?? []);
  const errors = [...layers, ...overrides]
    .filter((part) => !entries.has(part))
    .flatMap(({ rules }) => Object.keys(rules ?? {}))
    .filter((rule) => testRule.test(rule))
    .map(
      (rule) =>
        `${rule} has an entry of its own. Fix the findings; the globs and the severity of a test rule are in @zotlit/config/oxlint-test-rules.`,
    );
  const missing = required
    .filter((entry) => !overrides.includes(entry))
    .flatMap(({ rules }) => Object.keys(rules ?? {}));
  if (missing.length > 0)
    errors.push(
      `these test rules are missing: ${[...new Set(missing)].join(", ")}. Extend the config of @zotlit/config/oxlint; a plugin package also takes pluginCodeOverrides of @zotlit/config/oxlint-plugin-code, the Companion takes effectPluginOverrides of @zotlit/config/oxlint-effect-code, and the root config takes testRules.journeys.`,
    );
  return errors;
}
