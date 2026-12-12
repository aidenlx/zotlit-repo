import { recommended } from "@effect/tsgo/oxlint-presets";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OxlintOverride } from "oxlint";
import { defineConfig } from "oxlint";

import { testRules } from "./oxlint-test-rules.ts";
import { restrictImports } from "./restrict-imports.ts";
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

/** The key type of each Zotero integer domain, as its packages/db/src/lib/zt-*.ts module declares it. */
export function integerDomainTypes(): string[] {
  const lib = join(import.meta.dirname, "../db/src/lib");
  return readdirSync(lib)
    .filter((name) => name.startsWith("zt-") && !name.includes(".test."))
    .flatMap((name) =>
      [
        ...readFileSync(join(lib, name), "utf8").matchAll(
          /(?<=^export type )\w+(?=\s*=\s*keyof\s+typeof\s)/gmu,
        ),
      ].map(([type]) => type),
    );
}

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

/** Obsidian declares a global sleep that Node and a Web Worker lack, so no file reads it. */
export const sleepGlobal = {
  name: "sleep",
  message:
    "Obsidian's global sleep is absent in Node and in a Web Worker. Use delay from @zotlit/shared/async for a timed wait, or yieldToMain from @zotlit/plugin-kernel/yield-to-main.ts for a macrotask yield without timer clamping.",
};

const nodeFileGlobals = {
  globals: [...dateGlobals.globals, sleepGlobal],
  checkGlobalObject: true,
};

export const nodeFreeGlobals = {
  globals: [...nodeFileGlobals.globals, ...nodeGlobals.globals],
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

/** Eta compiles a template to JavaScript; only the engine of @zotlit/templates, which takes a JavaScriptConsent, may construct it. */
export const etaEngineFix =
  "Render Eta through TemplateEngine of @zotlit/templates (packages/templates/src/index.ts), which takes the JavaScriptConsent of the JavaScript Templates gate.";

export function jsPlugin(name: string): string {
  return join(import.meta.dirname, name);
}

export function nodeAllowed(files: string[]): OxlintOverride {
  return {
    files,
    rules: {
      "no-restricted-globals": ["error", nodeFileGlobals],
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

export const zustandPattern = {
  group: ["zustand", "zustand/**"],
  message:
    "Keep view state in Effect Atom (effect/reactivity) and read it through view atoms, so each fact has one owner and a read stops when its leaf closes (apps/obsidian/docs/adr/0082-obsidian-views-read-effect-services-through-view-atoms.md).",
};

/** These fixtures hold the settings slices, view services and setting tab of @zotlit/plugin-services alone, so only its own tests import them, through #__fixtures__. */
export const pluginServicesOwnFixturePaths = [
  "platform-settings",
  "view-atoms",
  "setting-tab",
].map((fixture) => ({
  name: `@zotlit/plugin-services/__fixtures__/${fixture}.ts`,
  message:
    "This fixture holds only the slices, view services and setting tab of @zotlit/plugin-services, so a test of another package that uses it runs without the slices of its own features. Build the fixture from the caller's definition: settingsOf (__fixtures__/settings.ts) with the caller's settings definition, settingTabHarness (__fixtures__/setting-tab-harness.ts) with the caller's tab services, and the caller's own view-service layer.",
}));

/** The Lezer tree of a Filter Expression serves only the expression editor (ADR 0062). */
export const filterExpressionEditorPath = {
  name: "@zotlit/filter-expression/editor",
  message:
    "Read a Filter Expression through its typed AST: parseExpressionAst or parsePartialExpressionAst of @zotlit/filter-expression. Only the expression editor in packages/template-workbench/src/core/language reads the Lezer tree, whose node names the grammar owns (ADR 0062).",
};

export const baseImports = restrictImports(
  { patterns: [], paths: [] },
  {
    add: [
      parentImportPattern,
      filterExpressionEditorPath,
      datePattern,
      zustandPattern,
      ...itemQuerySchemaPaths,
      ...uniqueIdPaths,
      fileSystemAdapterPath,
      ...pluginServicesOwnFixturePaths,
    ],
  },
);

/** Tests, configs and scripts can import the build-only schema, and no Mobile host loads them. */
const buildFileImports = restrictImports(baseImports, {
  allow: [...itemQuerySchemaPaths, fileSystemAdapterPath],
});

/** Node runs these scripts from source, where a relative path reaches src/ and the @/ alias does not resolve. */
export const scriptImports = restrictImports(buildFileImports, {
  allow: [parentImportPattern],
});

const effectV3Reason = "Effect v3 API";

type EffectRuleDecision = "error" | readonly ["off", reason: string];

const effectRuleDecisions: Record<string, EffectRuleDecision> = {
  "effecttsgo/abort-controller-in-effect": "error",
  "effecttsgo/acquire-release-disposable": "error",
  "effecttsgo/all-of-map-to-for-each": "error",
  "effecttsgo/any-unknown-in-error-context": "error",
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
  "effecttsgo/crypto-random-uuid": "error",
  "effecttsgo/crypto-random-uuid-in-effect": "error",
  "effecttsgo/deterministic-keys": [
    "off",
    "its keys follow the file path; ZotLit names service ids zotlit/<module>/<Name> (zotlit-services/service-tag-id), which e2e journeys and tests also read",
  ],
  "effecttsgo/duplicate-package": "error",
  "effecttsgo/effect-do-notation": "error",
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
  "effecttsgo/effect-try-without-catch": "error",
  "effecttsgo/error-payload-shadows-name": "error",
  "effecttsgo/experimental-api-usage": "error",
  "effecttsgo/extends-native-error": "error",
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
  "effecttsgo/for-loop-push-to-for-each": "error",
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
  "effecttsgo/global-fetch": [
    "off",
    "global-fetch-in-effect covers Effect code; plain code calls the fetch of the Obsidian, Zotero and Node hosts",
  ],
  "effecttsgo/global-fetch-in-effect": "error",
  "effecttsgo/global-json": [
    "off",
    "plain JSON.parse and JSON.stringify are the wire format of the Obsidian, Zotero and Node hosts; 1,721 of its hits sit outside Effect code",
  ],
  "effecttsgo/global-json-in-effect": "error",
  "effecttsgo/global-random": [
    "off",
    "global-random-in-effect covers Effect code; the 3 plain hits are test fixtures",
  ],
  "effecttsgo/global-random-in-effect": "error",
  "effecttsgo/global-timers": [
    "off",
    "global-timers-in-effect and zotlit-services/timer-in-effect cover Effect code; plain code needs the host timers",
  ],
  "effecttsgo/global-timers-in-effect": "error",
  "effecttsgo/instance-of-schema": "error",
  "effecttsgo/layer-merge-all-with-dependencies": "error",
  "effecttsgo/lazy-effect": "error",
  "effecttsgo/lazy-promise-in-effect-sync": "error",
  "effecttsgo/leaking-requirements": "error",
  "effecttsgo/manual-metric-tap-to-track": "error",
  "effecttsgo/map-const-to-as": "error",
  "effecttsgo/map-map-error-to-map-both": "error",
  "effecttsgo/map-some-catch-no-such-element": "error",
  "effecttsgo/map-some-to-as-some": "error",
  "effecttsgo/match-boolean-to-is-success": "error",
  "effecttsgo/match-effect-to-map-both": "error",
  "effecttsgo/match-effect-to-match": "error",
  "effecttsgo/match-to-result-or-option": "error",
  "effecttsgo/missed-pipeable-opportunity": [
    "off",
    "no autofix; 240 hits flag nested calls such as Effect.succeed(f(x)) that read as well nested, with no bug class",
  ],
  "effecttsgo/missing-concurrency-option": "error",
  "effecttsgo/missing-effect-context": "error",
  "effecttsgo/missing-effect-error": "error",
  "effecttsgo/missing-effect-service-dependency": ["off", effectV3Reason],
  "effecttsgo/missing-layer-context": "error",
  "effecttsgo/missing-pipeable-signature": [
    "off",
    "ZotLit exports plain functions that no caller pipes; 2,206 hits would add overloads without a bug class",
  ],
  "effecttsgo/missing-return-yield-star": "error",
  "effecttsgo/missing-star-in-yield-effect-gen": "error",
  "effecttsgo/multiple-catch-tag": "error",
  "effecttsgo/multiple-effect-provide": "error",
  "effecttsgo/nested-effect-gen-yield": "error",
  "effecttsgo/new-promise": "error",
  "effecttsgo/new-schema-class": "error",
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
  "effecttsgo/prefer-barrel-import": [
    "off",
    "it reads barrelImportPackages from the tsgo plugin options, which ZotLit does not set, so it reports nothing",
  ],
  "effecttsgo/prefer-effect-array": [
    "off",
    "native methods suffice; 18,500 rewrites, about 5,200 change a type or value, no bug class gained; bench in .scratch/effect-collections/RESULT.md",
  ],
  "effecttsgo/prefer-effect-record": [
    "off",
    "native methods suffice; 18,500 rewrites, about 5,200 change a type or value, no bug class gained; bench in .scratch/effect-collections/RESULT.md",
  ],
  "effecttsgo/prefer-effect-string": [
    "off",
    "native methods suffice; 18,500 rewrites, about 5,200 change a type or value, no bug class gained; bench in .scratch/effect-collections/RESULT.md",
  ],
  "effecttsgo/prefer-namespace-import": [
    "off",
    "it reads namespaceImportPackages from the tsgo plugin options, which ZotLit does not set, so it reports nothing",
  ],
  "effecttsgo/prefer-schema-over-json": "error",
  "effecttsgo/prefer-schema-tagged-error": "error",
  "effecttsgo/prefer-schema-type-property": "error",
  "effecttsgo/prefer-succeed-some-or-none": "error",
  "effecttsgo/prefer-typed-schema-decoder": "error",
  "effecttsgo/prefer-unsafe-constructor": "error",
  "effecttsgo/process-env": [
    "off",
    "process-env-in-effect covers Effect code; plain code reads Node scripts and build config",
  ],
  "effecttsgo/process-env-in-effect": "error",
  "effecttsgo/promise-all-in-effect": "error",
  "effecttsgo/promise-in-effect-success": "error",
  "effecttsgo/promise-race-in-effect": "error",
  "effecttsgo/provide-layer-succeed-to-provide-service": "error",
  "effecttsgo/provide-merge-all-to-array": "error",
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
  "effecttsgo/schema-sync": "error",
  "effecttsgo/schema-sync-in-effect": "error",
  "effecttsgo/schema-union-of-literals": ["off", effectV3Reason],
  "effecttsgo/scope-in-layer-effect": ["off", effectV3Reason],
  "effecttsgo/service-not-as-class": "error",
  "effecttsgo/strict-boolean-expressions": [
    "off",
    "with default options it reports 8,800 hits, mostly string and nullable-object conditions that read clearly; probe in .scratch/effect-rule-probe/RESULT.md",
  ],
  "effecttsgo/strict-effect-provide": "error",
  "effecttsgo/suspend-fail-to-fail-sync": "error",
  "effecttsgo/sync-to-succeed": "error",
  "effecttsgo/timeout-catch-tag-to-timeout-or-else": "error",
  "effecttsgo/try-catch-in-effect-gen": "error",
  "effecttsgo/type-union-to-schema-union": "error",
  "effecttsgo/unknown-in-effect-catch": "error",
  "effecttsgo/unnecessary-arrow-block": "error",
  "effecttsgo/unnecessary-effect-gen": "error",
  "effecttsgo/unnecessary-fail-yieldable-error": "error",
  "effecttsgo/unnecessary-pipe": "error",
  "effecttsgo/unnecessary-pipe-chain": "error",
  "effecttsgo/unnecessary-typeof-type": "error",
  "effecttsgo/unsafe-effect-type-assertion": "error",
  "effecttsgo/unstable-api-usage": "error",
  "effecttsgo/yield-in-call-argument": "error",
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

const testSupportFiles = [
  "**/*.{test,spec,bench,browser-test}.{ts,tsx,js,mjs}",
  "**/*.e2e.ts",
  "**/__fixtures__/**",
  "**/__fixtures__.ts",
  "**/__mocks__/**",
  "**/bench/**",
];

/** The modules that read Obsidian's private embedRegistry and replaceCode, each with a fallback for a missing member (ADR 0068). */
const guardedPrivateMemberModules = [
  "**/packages/query-views/src/obsidian/query-view/obsidian-private/embed-registry.ts",
  "**/packages/query-views/src/obsidian/query-view/block-write.ts",
  "**/packages/pdf-reader/src/obsidian/takeover.ts",
  // They declare the members, name them for the rule, or stand in for them in a test.
  "**/packages/obsidian-kit/src/typings/obsidian-ex.d.ts",
  "**/packages/config/oxlint-plugin-private-api.ts",
  "**/packages/pdf-reader/test/**",
];

export function jsonWireText(files: string[]): OxlintOverride {
  return {
    files,
    rules: {
      "effecttsgo/global-json-in-effect": "off",
      "effecttsgo/prefer-schema-over-json": "off",
    },
  };
}

export function promiseBridge(files: string[]): OxlintOverride {
  return {
    files,
    rules: { "effecttsgo/new-promise": "off" },
  };
}

const baseConfig = defineConfig({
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
    join(import.meta.dirname, "oxlint-plugin-db.ts"),
    join(import.meta.dirname, "oxlint-plugin-errors.ts"),
    join(import.meta.dirname, "oxlint-plugin-keyboard.ts"),
    join(import.meta.dirname, "oxlint-plugin-messages.ts"),
    join(import.meta.dirname, "oxlint-plugin-regex.ts"),
    join(import.meta.dirname, "oxlint-plugin-runtime.ts"),
    join(import.meta.dirname, "oxlint-plugin-types.ts"),
  ],
  rules: {
    "zotlit-build/no-undeclared-env": "error",
    "zotlit-build/no-app-path": "error",
    "zotlit-classes/no-ts-private": "error",
    "zotlit-comments/no-tracker-reference": "error",
    "zotlit-comments/require-description": "error",
    "zotlit-db/account-user-id": "error",
    "zotlit-errors/no-effect-die": "error",
    "zotlit-errors/no-effect-or-die": "error",
    "zotlit-errors/no-throw-in-effect": "error",
    "zotlit-errors/no-exists-check-before-file-op": "error",
    "zotlit-keyboard/no-key-event-property": "error",
    "zotlit-messages/no-computed-message": "error",
    "zotlit-messages/no-message-in-cli": "error",
    "zotlit-types/no-chained-type-assertions": "error",
    "zotlit-types/no-report-text-cast": "error",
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
    "zotlit-regex/capture-group": "error",
    "zotlit-regex/dynamic-pattern": "error",
    "zotlit-regex/arkregex-import": "error",
    "zotlit-regex/as-source": "error",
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
    "zotlit-runtime/no-obsidian-global-at-load": "error",
    "zotlit-runtime/no-dynamic-module": [
      "error",
      { modules: ["eta", "eta/core"], message: etaEngineFix },
    ],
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
    "typescript/no-explicit-any": "error",
    "typescript/no-unsafe-member-access": "error",
    "typescript/no-unsafe-assignment": "error",
    "typescript/no-unsafe-call": "error",
    "typescript/no-unsafe-return": "error",
    "typescript/no-unsafe-argument": "error",
    "typescript/switch-exhaustiveness-check": [
      "error",
      { considerDefaultExhaustiveForUnions: true },
    ],
    "typescript/no-deprecated": "error",
    "typescript/strict-boolean-expressions": [
      "error",
      {
        allowString: true,
        allowNumber: false,
        allowNullableObject: true,
        allowNullableBoolean: true,
        allowNullableString: true,
        allowNullableNumber: false,
        allowNullableEnum: false,
        allowAny: true,
      },
    ],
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
    // A test provides its layer to the Effect under test: it.effect with Effect.provide is the repo's test pattern, and a test file is the entry point of its Effect.
    {
      files: [
        "**/*.{test,spec,bench,browser-test}.{ts,tsx}",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
        "**/__mocks__/**",
      ],
      rules: { "effecttsgo/strict-effect-provide": "off" },
    },
    // These packages are not Effect programs (under 12% of their files import effect); the defect rules stay on in Effect programs.
    {
      files: [
        ...[
          "drizzle-sqlite-wasm",
          "page-store",
          "db-testing",
          "e2e",
          "templates",
          "reader-messages",
          "pdfjs",
          "pdf-structure",
          "filter-expression",
          "reader-api",
          "zotero-types",
          "search-tokenizer",
          "electron-renderer",
          "zotero-compat",
          "paraglide-vite",
          "obsidian-i18n",
          "ui",
          "resource-pack",
          "scripts",
          "plugin-messages",
          "config",
        ].map((name) => `**/packages/${name}/**`),
        ...["zotero", "resources", "reader"].map(
          (name) => `**/apps/${name}/**`,
        ),
      ],
      rules: {
        "zotlit-errors/no-effect-die": "off",
        "zotlit-errors/no-effect-or-die": "off",
        "zotlit-errors/no-throw-in-effect": "off",
      },
    },
    {
      // The file-ops policy covers the plugin's files; tests, tools and the End-to-end Run own their temporary files.
      files: [
        ...testSupportFiles,
        "scripts/**",
        "{apps,packages}/*/scripts/**",
        "**/packages/{e2e,scripts,config}/**",
      ],
      rules: { "zotlit-errors/no-exists-check-before-file-op": "off" },
    },
    {
      // Tests build deferred Promises, decode fixtures with decodeSync and read or write fixture JSON, where a throw fails the test.
      files: testSupportFiles,
      rules: {
        "effecttsgo/global-json-in-effect": "off",
        "effecttsgo/new-promise": "off",
        "effecttsgo/prefer-schema-over-json": "off",
        "effecttsgo/schema-sync": "off",
      },
    },
    {
      // plain JavaScript files carry no type information, so every value in them has type any
      files: ["**/*.{js,mjs,cjs}"],
      rules: {
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-return": "off",
        "typescript/no-unsafe-argument": "off",
      },
    },
    {
      // plain JavaScript has no types for regex(...) to give its groups
      files: ["**/*.{js,mjs,cjs}"],
      rules: { "zotlit-regex/capture-group": "off" },
    },
    {
      files: [
        "**/shell/templates/scripts/build.mjs",
        "**/scripts/lib/shell/embedded-worker.ts",
      ],
      rules: { "zotlit-build/strict-execution-order": "error" },
    },
    {
      // vendored and generated sources stay byte-identical to their upstream or generator output
      files: ["packages/pdf-structure/src/vendor/**", "**/src/generated/**"],
      rules: {
        "typescript/strict-boolean-expressions": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-return": "off",
        "typescript/no-unsafe-argument": "off",
      },
    },
    {
      files: ["packages/e2e/src/**"],
      rules: {
        "typescript/no-deprecated": [
          "error",
          {
            allow: [
              // e2e page callbacks read raw runtime state, including private leaf state, in serialized callbacks
              { from: "package", package: "obsidian", name: "activeLeaf" },
            ],
          },
        ],
      },
    },
    {
      // the key module reads keyCode, which and isComposing for the IME keyCode 229 check, and its tests build those events
      files: [
        "**/ui/src/ime.ts",
        "**/ui/src/ime.test.ts",
        "**/src/core/find/find.browser-test.ts",
      ],
      rules: {
        "zotlit-keyboard/no-key-event-property": "off",
        "typescript/no-deprecated": "off",
      },
    },
    {
      // the e2e input module builds the synthetic key, IME and text events that journeys send through page.input, with the legacy keyCode, which, isComposing and execCommand
      files: ["packages/e2e/src/page-input.ts"],
      rules: {
        "zotlit-keyboard/no-key-event-property": "off",
        "typescript/no-deprecated": "off",
      },
    },
    {
      files: ["**/*.{ts,tsx,mts}"],
      // Real browser timing is the subject of browser tests.
      excludeFiles: ["**/*.browser-test.ts"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-services.ts")],
      rules: { "zotlit-services/timer-in-effect": "error" },
    },
    {
      files: ["**/*.{ts,tsx,mts}"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-services.ts")],
      rules: { "zotlit-services/atom-registry-make": "error" },
    },
    {
      files: ["**/*.{ts,tsx,mts}"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-boundaries.ts")],
      rules: { "zotlit-boundaries/schema-optional-key": "error" },
    },
    {
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: testSupportFiles,
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-services.ts")],
      rules: { "zotlit-services/build-runtime-in-tests": "error" },
    },
    {
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: ["**/*.test.{ts,tsx}"],
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-services.ts")],
      rules: {
        "zotlit-services/effect-native-resources": "error",
        "zotlit-services/no-legacy-service": "error",
        "zotlit-services/sync-async-dispose": "error",
      },
    },
    {
      // Each API that one module owns: the rule names its owners.
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: testSupportFiles,
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-owners.ts")],
      rules: {
        "zotlit-owners/file-menu": "error",
        "zotlit-owners/library-log-sink": "error",
        "zotlit-owners/cloud-contract-client": "error",
      },
    },
    {
      // An Obsidian update can change or remove these private members, so the guarded modules alone read them and a fix knows where to look. A test or its host stands in for them.
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: testSupportFiles,
      jsPlugins: [join(import.meta.dirname, "oxlint-plugin-private-api.ts")],
      rules: {
        "zotlit-private/guarded-member": [
          "error",
          { modules: guardedPrivateMemberModules },
        ],
      },
    },
    ...testRules.base,
    {
      // Tests, configs and scripts can import the build-only schema.
      files: [
        "**/*.{test,spec}.{ts,tsx,js,jsx}",
        "**/*.{config,setup}.{ts,js,mjs,cjs}",
        "**/scripts/**",
      ],
      rules: {
        "no-restricted-imports": ["error", buildFileImports],
      },
    },
    {
      // The module that wraps arkregex and builds the pattern that is dynamic on purpose.
      files: ["**/packages/config/src/worker/regex.ts"],
      rules: {
        "zotlit-regex/arkregex-import": "off",
        "zotlit-regex/dynamic-pattern": "off",
      },
    },
    {
      // The module that defines the hook that the useId ban points to.
      files: ["**/use-unique-id.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(baseImports, { allow: uniqueIdPaths }),
        ],
      },
    },
  ],
});

export default baseConfig;

export const nonEffectConfig = defineConfig({
  extends: [baseConfig],
  rules: {
    // this package holds no Effect program: its errors are thrown and caught as plain exceptions
    "effecttsgo/any-unknown-in-error-context": "off",
    "effecttsgo/effect-try-without-catch": "off",
    "effecttsgo/extends-native-error": "off",
    "effecttsgo/instance-of-schema": "off",
    "effecttsgo/prefer-schema-tagged-error": "off",
  },
});
