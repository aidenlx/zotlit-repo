import { recommended } from "@effect/tsgo/oxlint-presets";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OxlintOverride } from "oxlint";
import { defineConfig } from "oxlint";

import { FOLDER_ZONES, ZONES } from "./runtime-zones.ts";

export const parentImportPattern = {
  group: ["../**", "./../**", "@/**"],
  message:
    "Use a # subpath import from the package's imports field instead of a parent-directory relative import or a tsconfig path alias.",
};

export const itemQuerySchemaPaths = [
  {
    name: "@zotlit/item-query/schema",
    allowTypeImports: true,
    message:
      "The Item Query Schema is build-only. Import runtime values from @zotlit/item-query.",
  },
  {
    name: "@zotlit/item-query/query.schema.json",
    allowTypeImports: true,
    message:
      "The generated Item Query Schema is build-only and must stay out of runtime bundles.",
  },
];

export const fileSystemAdapterPath = {
  name: "obsidian",
  importNames: ["FileSystemAdapter"],
  message:
    "This file loads on Obsidian Mobile, where the vault has no folder on disk and the file-system adapter is absent. Read the vault's place on disk from VaultDiskOption (@zotlit/obsidian-kit/obsidian-vault-disk.ts), which is None on Mobile, or from VaultDisk in a desktop-zone file.",
};

export const uniqueIdPaths = ["react", "preact/compat", "preact/hooks"].map(
  (name) => ({
    name,
    importNames: ["useId"],
    message:
      "Use useUniqueId from @zotlit/ui: useId counts within one Preact root, so two views in one window share its ids.",
  }),
);

export function withoutFileSystemAdapter<
  T extends { readonly paths: readonly object[] },
>(options: T): T {
  return {
    ...options,
    paths: options.paths.filter((path) => path !== fileSystemAdapterPath),
  };
}

const dateFix =
  "Use Temporal outside Effect and DateTime in Effect code (DateTime.now or Clock for the current time). A library that takes or gives a Date converts in its adapter module.";

export const dateGlobals = {
  globals: [{ name: "Date", message: dateFix }],
  checkGlobalObject: true,
};

const nodeGlobalFix =
  "This file also loads in a Web Worker or on Obsidian Mobile, where Node is absent. Take the value from the host: a service such as ObsidianEnv, or a parameter that the desktop host passes.";

export const nodeImportFix =
  "This file also loads in a Web Worker or on Obsidian Mobile, where Node is absent. Put the Node code in a desktop-zone file behind a service that only the desktop host supplies.";

export const nodeGlobalNames = ["process", "Buffer", "require"];

export const nodeGlobals = {
  globals: nodeGlobalNames.map((name) => ({
    name,
    message: nodeGlobalFix,
  })),
  checkGlobalObject: true,
};

export const nodeFreeGlobals = {
  globals: [...dateGlobals.globals, ...nodeGlobals.globals],
  checkGlobalObject: true,
};

const nodeExemptFiles = [
  "**/*.{test,spec,bench,browser-test}.{ts,tsx,js,mjs}",
  "**/*.e2e.ts",
  "**/__fixtures__/**",
  "**/__fixtures__.ts",
  "**/__mocks__/**",
  "**/*.{config,setup,preset}.{ts,js,mjs,cjs}",
  "scripts/**",
  "{apps,packages}/*/scripts/**",
  ...Object.entries(FOLDER_ZONES)
    .filter(([, zone]) =>
      (ZONES[zone].capabilities as readonly string[]).includes("node"),
    )
    .map(([folder]) => `**/src/${folder}/**`),
];

export function jsPlugin(name: string): string {
  return join(import.meta.dirname, name);
}

export function nodeAllowed(files: string[]): OxlintOverride {
  return {
    files,
    rules: {
      "no-restricted-globals": ["error", dateGlobals],
      // These files run only where Node exists, so never on Obsidian Mobile.
      "zotlit-runtime/no-node-builtin": "off",
      "zotlit-runtime/no-app-kind-branch": "off",
    },
  };
}

export const dateTypes = { types: { Date: dateFix } };

export const datePattern = {
  group: ["date-fns", "date-fns/**", "dayjs", "dayjs/**"],
  message: dateFix,
};

export const valibotPattern = {
  group: ["valibot", "valibot/**", "@hono/valibot-validator"],
  message:
    "Use Schema from effect to validate input; see policies/input-validation.md.",
};

export const baseImports = {
  patterns: [parentImportPattern, datePattern, valibotPattern],
  paths: [...itemQuerySchemaPaths, ...uniqueIdPaths, fileSystemAdapterPath],
};

const adoptionReason = "decided in C1-C4 of the Effect practices adoption";

const effectV3Reason = "Effect v3 API";

type EffectRuleDecision = "error" | readonly ["off", reason: string];

const effectRuleDecisions: Record<string, EffectRuleDecision> = {
  "effecttsgo/abort-controller-in-effect": "error",
  "effecttsgo/acquire-release-disposable": "error",
  "effecttsgo/all-of-map-to-for-each": "error",
  "effecttsgo/any-unknown-in-error-context": ["off", adoptionReason],
  "effecttsgo/api-stability-leak": [
    "off",
    "the maintainers preset checks the public API of a published Effect library",
  ],
  "effecttsgo/async-function": [
    "off",
    "Obsidian, Zotero and Promise-based library hooks have to be async",
  ],
  "effecttsgo/catch-all-tag-dispatch-to-catch-tag": "error",
  "effecttsgo/catch-all-to-map-error": "error",
  "effecttsgo/catch-chain-to-first-success-of": "error",
  "effecttsgo/catch-conditional-refail-to-catch-if": "error",
  "effecttsgo/catch-die-to-or-die": "error",
  "effecttsgo/catch-if-tag-to-catch-tag": "error",
  "effecttsgo/catch-refail-to-tap-error": "error",
  "effecttsgo/catch-tag-to-catch-reason": "error",
  "effecttsgo/catch-to-ignore": "error",
  "effecttsgo/catch-to-or-else-succeed": "error",
  "effecttsgo/catch-unfailable-effect": "error",
  "effecttsgo/class-self-mismatch": "error",
  "effecttsgo/crypto-random-uuid": ["off", adoptionReason],
  "effecttsgo/crypto-random-uuid-in-effect": ["off", adoptionReason],
  "effecttsgo/deterministic-keys": ["off", adoptionReason],
  "effecttsgo/duplicate-package": "error",
  "effecttsgo/effect-do-notation": ["off", adoptionReason],
  "effecttsgo/effect-fn-iife": "error",
  "effecttsgo/effect-fn-implicit-any": "error",
  "effecttsgo/effect-fn-opportunity": "error",
  "effecttsgo/effect-gen-uses-adapter": "error",
  "effecttsgo/effect-in-failure": "error",
  "effecttsgo/effect-in-void-success": "error",
  "effecttsgo/effect-map-flatten": "error",
  "effecttsgo/effect-map-void": "error",
  "effecttsgo/effect-sleep-zero-to-yield-now": "error",
  "effecttsgo/effect-succeed-with-undefined": "error",
  "effecttsgo/effect-succeed-with-void": "error",
  "effecttsgo/effect-try-without-catch": ["off", adoptionReason],
  "effecttsgo/error-payload-shadows-name": "error",
  "effecttsgo/experimental-api-usage": "error",
  "effecttsgo/extends-native-error": ["off", adoptionReason],
  "effecttsgo/fail-cause-to-constructor": "error",
  "effecttsgo/flat-map-conditional-to-filter-or-fail": "error",
  "effecttsgo/flat-map-identity-to-flatten": "error",
  "effecttsgo/flat-map-ignored-param-to-and-then": "error",
  "effecttsgo/flat-map-map-to-zip-with": "error",
  "effecttsgo/flat-map-provide-service-to-provide-service-effect": "error",
  "effecttsgo/flat-map-to-map": "error",
  "effecttsgo/flat-map-to-tap": "error",
  "effecttsgo/floating-effect": "error",
  "effecttsgo/floating-effect-in-vitest": "error",
  "effecttsgo/for-loop-push-to-for-each": ["off", adoptionReason],
  "effecttsgo/generic-effect-services": ["off", effectV3Reason],
  "effecttsgo/global-console": [
    "off",
    "the feature packages turn it on through pluginCodeRules",
  ],
  "effecttsgo/global-console-in-effect": [
    "off",
    "the feature packages turn it on through pluginCodeRules",
  ],
  "effecttsgo/global-date": "error",
  "effecttsgo/global-date-in-effect": "error",
  "effecttsgo/global-error-in-effect-catch": "error",
  "effecttsgo/global-error-in-effect-failure": "error",
  "effecttsgo/global-fetch": ["off", adoptionReason],
  "effecttsgo/global-fetch-in-effect": "error",
  "effecttsgo/global-json": ["off", adoptionReason],
  "effecttsgo/global-json-in-effect": ["off", adoptionReason],
  "effecttsgo/global-random": ["off", adoptionReason],
  "effecttsgo/global-random-in-effect": ["off", adoptionReason],
  "effecttsgo/global-timers": ["off", adoptionReason],
  "effecttsgo/global-timers-in-effect": ["off", adoptionReason],
  "effecttsgo/instance-of-schema": ["off", adoptionReason],
  "effecttsgo/layer-merge-all-with-dependencies": "error",
  "effecttsgo/lazy-effect": "error",
  "effecttsgo/lazy-promise-in-effect-sync": "error",
  "effecttsgo/leaking-requirements": "error",
  "effecttsgo/manual-metric-tap-to-track": "error",
  "effecttsgo/map-const-to-as": "error",
  "effecttsgo/map-map-error-to-map-both": ["off", adoptionReason],
  "effecttsgo/map-some-catch-no-such-element": "error",
  "effecttsgo/map-some-to-as-some": "error",
  "effecttsgo/match-boolean-to-is-success": "error",
  "effecttsgo/match-effect-to-map-both": "error",
  "effecttsgo/match-effect-to-match": "error",
  "effecttsgo/match-to-result-or-option": "error",
  "effecttsgo/missed-pipeable-opportunity": ["off", adoptionReason],
  "effecttsgo/missing-concurrency-option": ["off", adoptionReason],
  "effecttsgo/missing-effect-context": "error",
  "effecttsgo/missing-effect-error": "error",
  "effecttsgo/missing-effect-service-dependency": ["off", effectV3Reason],
  "effecttsgo/missing-layer-context": "error",
  "effecttsgo/missing-pipeable-signature": ["off", adoptionReason],
  "effecttsgo/missing-return-yield-star": "error",
  "effecttsgo/missing-star-in-yield-effect-gen": "error",
  "effecttsgo/multiple-catch-tag": "error",
  "effecttsgo/multiple-effect-provide": "error",
  "effecttsgo/nested-effect-gen-yield": ["off", adoptionReason],
  "effecttsgo/new-promise": ["off", adoptionReason],
  "effecttsgo/new-schema-class": ["off", adoptionReason],
  "effecttsgo/node-builtin-import": [
    "off",
    "zotlit-runtime/no-node-builtin rejects Node imports outside the Node runtime zones",
  ],
  "effecttsgo/non-object-effect-service-type": ["off", effectV3Reason],
  "effecttsgo/obsolete-match-import": "error",
  "effecttsgo/obsolete-schema-import": "error",
  "effecttsgo/on-exit-failure-to-on-error": "error",
  "effecttsgo/option-match-to-from-option": "error",
  "effecttsgo/outdated-api": "error",
  "effecttsgo/overridden-schema-constructor": "error",
  "effecttsgo/prefer-barrel-import": ["off", adoptionReason],
  "effecttsgo/prefer-effect-array": ["off", adoptionReason],
  "effecttsgo/prefer-effect-record": ["off", adoptionReason],
  "effecttsgo/prefer-effect-string": ["off", adoptionReason],
  "effecttsgo/prefer-namespace-import": ["off", adoptionReason],
  "effecttsgo/prefer-schema-over-json": ["off", adoptionReason],
  "effecttsgo/prefer-schema-tagged-error": ["off", adoptionReason],
  "effecttsgo/prefer-schema-type-property": ["off", adoptionReason],
  "effecttsgo/prefer-succeed-some-or-none": "error",
  "effecttsgo/prefer-typed-schema-decoder": "error",
  "effecttsgo/prefer-unsafe-constructor": "error",
  "effecttsgo/process-env": ["off", adoptionReason],
  "effecttsgo/process-env-in-effect": "error",
  "effecttsgo/promise-all-in-effect": ["off", adoptionReason],
  "effecttsgo/promise-in-effect-success": "error",
  "effecttsgo/promise-race-in-effect": ["off", adoptionReason],
  "effecttsgo/provide-layer-succeed-to-provide-service": "error",
  "effecttsgo/provide-merge-all-to-array": ["off", adoptionReason],
  "effecttsgo/race-first-with-sleep-to-timeout": "error",
  "effecttsgo/redundant-map-error": "error",
  "effecttsgo/redundant-or-die": "error",
  "effecttsgo/redundant-schema-tag-identifier": "error",
  "effecttsgo/result-match-to-from-result": "error",
  "effecttsgo/return-effect-in-gen": "error",
  "effecttsgo/run-effect-inside-effect": "error",
  "effecttsgo/run-of-exit-to-run-exit": "error",
  "effecttsgo/schema-class-missing-brand": "error",
  "effecttsgo/schema-class-object-literal": "error",
  "effecttsgo/schema-literal-non-finite": "error",
  "effecttsgo/schema-number": "error",
  "effecttsgo/schema-opaque-instance-member": "error",
  "effecttsgo/schema-struct-with-tag": "error",
  "effecttsgo/schema-sync": [
    "off",
    "schema-sync-in-effect already covers the case that matters",
  ],
  "effecttsgo/schema-sync-in-effect": "error",
  "effecttsgo/schema-union-of-literals": ["off", effectV3Reason],
  "effecttsgo/scope-in-layer-effect": ["off", effectV3Reason],
  "effecttsgo/service-not-as-class": ["off", adoptionReason],
  "effecttsgo/strict-boolean-expressions": ["off", adoptionReason],
  "effecttsgo/strict-effect-provide": ["off", adoptionReason],
  "effecttsgo/suspend-fail-to-fail-sync": "error",
  "effecttsgo/sync-to-succeed": "error",
  "effecttsgo/timeout-catch-tag-to-timeout-or-else": "error",
  "effecttsgo/try-catch-in-effect-gen": "error",
  "effecttsgo/type-union-to-schema-union": ["off", adoptionReason],
  "effecttsgo/unknown-in-effect-catch": "error",
  "effecttsgo/unnecessary-arrow-block": ["off", adoptionReason],
  "effecttsgo/unnecessary-effect-gen": "error",
  "effecttsgo/unnecessary-fail-yieldable-error": "error",
  "effecttsgo/unnecessary-pipe": "error",
  "effecttsgo/unnecessary-pipe-chain": "error",
  "effecttsgo/unnecessary-typeof-type": "error",
  "effecttsgo/unsafe-effect-type-assertion": "error",
  "effecttsgo/unstable-api-usage": "error",
  "effecttsgo/yield-in-call-argument": ["off", adoptionReason],
};

const installedEffectRules = Object.keys(
  (
    JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL(
            "oxlint-schema.json",
            import.meta.resolve("@effect/tsgo/package.json"),
          ),
        ),
        "utf8",
      ),
    ) as { definitions: { DummyRuleMap: { properties: object } } }
  ).definitions.DummyRuleMap.properties,
).filter((rule) => rule.startsWith("effecttsgo/"));

const undecidedEffectRules = installedEffectRules.filter(
  (rule) => !Object.hasOwn(effectRuleDecisions, rule),
);

if (undecidedEffectRules.length > 0) {
  throw new Error(
    `Each installed @effect/tsgo rule needs a row in effectRuleDecisions (packages/config/oxlint.base.ts), "error" or ["off", reason]. Rules without a row: ${undecidedEffectRules.join(", ")}`,
  );
}

const effectRules = Object.fromEntries(
  Object.entries(effectRuleDecisions).map(([rule, decision]) => [
    rule,
    decision === "error" ? decision : decision[0],
  ]),
);

export default defineConfig({
  extends: [recommended],
  options: {
    typeAware: true,
    typeCheck: true,
  },
  plugins: [
    "react",
    "react-perf",
    "eslint",
    "typescript",
    "unicorn",
    "oxc",
    "import",
    "promise",
    "vitest",
  ],
  jsPlugins: [
    join(import.meta.dirname, "oxlint-plugin-build.ts"),
    join(import.meta.dirname, "oxlint-plugin-classes.ts"),
    join(import.meta.dirname, "oxlint-plugin-comments.ts"),
    join(import.meta.dirname, "oxlint-plugin-messages.ts"),
    join(import.meta.dirname, "oxlint-plugin-regex.ts"),
    join(import.meta.dirname, "oxlint-plugin-runtime.ts"),
  ],
  rules: {
    "zotlit-build/no-undeclared-env": "error",
    "zotlit-build/no-app-path": "error",
    "zotlit-classes/no-ts-private": "error",
    "zotlit-comments/no-tracker-reference": "error",
    "zotlit-messages/no-computed-message": "error",
    "react/refs": "error",
    "react/immutability": "error",
    "react/set-state-in-effect": "error",
    // It applies only when the React Compiler runs.
    "react/preserve-manual-memoization": "off",
    "react-hooks/exhaustive-deps": "error",
    "typescript/require-array-sort-compare": "error",
    "typescript/no-base-to-string": "error",
    "typescript/restrict-template-expressions": "error",
    "typescript/triple-slash-reference": "error",
    "unicorn/no-useless-spread": "error",
    "import/namespace": ["error", { allowComputed: true }],
    "vitest/no-disabled-tests": "error",
    "no-eval": "error",
    "zotlit-regex/untyped-named-group": "error",
    "no-unused-expressions": "error",
    // Its reports were `.then(done, done)` calls or Effect code.
    "promise/no-callback-in-promise": "off",
    "import/extensions": [
      "error",
      "always",
      { ignorePackages: true, checkTypeImports: true },
    ],
    "no-restricted-globals": ["error", nodeFreeGlobals],
    "zotlit-runtime/no-node-builtin": ["error", { message: nodeImportFix }],
    "zotlit-runtime/no-app-kind-branch": "error",
    "zotlit-runtime/no-file-url-pathname": "error",
    "typescript/no-restricted-types": ["error", dateTypes],
    ...effectRules,
    "typescript/prefer-promise-reject-errors": "error",
    "typescript/only-throw-error": "error",
    "typescript/no-unnecessary-type-assertion": "error",
    "typescript/no-misused-promises": "error",
    "typescript/no-unsafe-enum-comparison": "error",
    "typescript/no-unsafe-function-type": "error",
    "typescript/no-this-alias": "error",
    "typescript/no-empty-object-type": "error",
    "typescript/unbound-method": "error",
    "typescript/no-non-null-asserted-optional-chain": "error",
    "eslint/no-fallthrough": "error",
    "eslint/no-var": "error",
    "eslint/no-unexpected-multiline": "error",
    "eslint/no-self-compare": "error",
    "eslint/no-empty": "error",
    "eslint/require-yield": "error",
    "eslint/no-misleading-character-class": "error",
    "eslint/no-irregular-whitespace": "error",
    "eslint/no-unsafe-optional-chaining": "error",
    "eslint/no-unsafe-finally": "error",
    "eslint/no-shadow-restricted-names": "error",
    "eslint/no-constant-binary-expression": "error",
    "typescript/no-non-null-assertion": "off",
    "typescript/no-explicit-any": "off",
    "typescript/ban-ts-comment": "off",
    "typescript/prefer-readonly": "error",
    "typescript/no-redundant-type-constituents": "error",

    "no-unused-vars": "error",
    "no-param-reassign": "error",
    "default-param-last": "error",
    "max-params": ["error", { max: 3 }],
    "vitest/no-large-snapshots": ["error", { inlineMaxSize: 50 }],
    "vitest/no-conditional-expect": "error",
    "typescript/no-floating-promises": "error",
    // It flags a rejection assertion attached before time advances (policies/test-timing.md).
    "vitest/valid-expect": "off",
    // Default rules with an untriaged backlog; enable each when its findings are fixed.
    "vitest/require-to-throw-message": "off",
    "vitest/require-mock-type-parameters": "off",
    "vitest/expect-expect": "off",
    "vitest/no-standalone-expect": "off",
    "vitest/valid-describe-callback": "off",
    "vitest/valid-title": "off",
    "no-else-return": "error",
    "prefer-template": "warn",
    "no-useless-concat": "error",

    "unicorn/prefer-number-properties": "error",
    "unicorn/prefer-import-meta-properties": "error",
    "unicorn/prefer-string-replace-all": "error",
    "no-restricted-imports": ["error", baseImports],
    "typescript/consistent-type-imports": [
      "error",
      { fixStyle: "separate-type-imports", disallowTypeAnnotations: false },
    ],
    "import/consistent-type-specifier-style": ["error", "prefer-top-level"],
  },
  overrides: [
    nodeAllowed(nodeExemptFiles),
    {
      files: ["**/*.{ts,tsx,mts}"],
      // Real browser timing is the subject of browser tests.
      excludeFiles: ["**/*.browser-test.ts"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-services.ts")],
      rules: { "zotlit-services/timer-in-effect": "error" },
    },
    {
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: ["**/*.test.{ts,tsx}"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-services.ts")],
      rules: {
        "zotlit-services/effect-native-resources": "error",
        "zotlit-services/no-legacy-service": "error",
      },
    },
    {
      files: ["**/*.test.{ts,tsx}"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-effect-tests.ts")],
      rules: {
        "zotlit-effect-tests/no-effect-run-in-test": "error",
        "zotlit-effect-tests/no-real-timer-in-effect-test": "error",
      },
    },
    {
      files: ["**/*.{ts,tsx,mts}"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-effect-tests.ts")],
      rules: { "zotlit-effect-tests/service-stub": "error" },
    },
    {
      files: ["**/*.test.{ts,tsx}", "**/__fixtures__.ts", "**/__fixtures__/**"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-effect-tests.ts")],
      rules: { "zotlit-effect-tests/typed-fake": "error" },
    },
    {
      files: ["**/*.test.{ts,tsx,mts,mjs,js}"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-tests.ts")],
      rules: {
        "zotlit-tests/no-mounted-view-test": "error",
        "zotlit-tests/no-mutation-observer": "error",
        "zotlit-tests/no-source-text": "error",
        "zotlit-tests/no-internal-mock": "error",
        "zotlit-tests/no-test-output": "error",
      },
    },
    {
      files: ["**/__fixtures__/**", "**/__fixtures__.ts"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-tests.ts")],
      rules: {
        "zotlit-tests/no-internal-mock": "error",
        "zotlit-tests/no-mounted-view-test": "error",
        "zotlit-tests/no-mutation-observer": "error",
      },
    },
    {
      files: ["**/*.{test,spec}.{ts,tsx}", "**/*.e2e.ts"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-tests.ts")],
      rules: { "zotlit-tests/no-class-assertion": "error" },
    },
    {
      files: ["**/*.test.{ts,tsx}"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-tests.ts")],
      rules: { "zotlit-tests/no-markup-assertion": "error" },
    },
    {
      // Tests, configs and scripts can import the build-only schema.
      files: [
        "**/*.{test,spec}.{ts,tsx,js,jsx}",
        "**/*.{config,setup}.{ts,js,mjs,cjs}",
        "**/scripts/**",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [parentImportPattern, datePattern, valibotPattern],
            paths: uniqueIdPaths,
          },
        ],
      },
    },
    {
      // The module that defines the hook that the useId ban points to.
      files: ["**/use-unique-id.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [parentImportPattern, datePattern, valibotPattern],
            paths: itemQuerySchemaPaths,
          },
        ],
      },
    },
  ],
});
