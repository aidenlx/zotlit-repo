import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync, Visitor } from "oxc-parser";
import type { OxlintOverride } from "oxlint";
import { defineConfig } from "oxlint";

import { HOST_READS, INERT_SERVICES } from "./host-reads.ts";
import { resolveSource } from "./oxlint-ast.ts";
import baseConfig, {
  envDeclaredOverride,
  etaModules,
  jsPlugin,
  nonEffectConfig as generalNonEffectConfig,
  testSupportFiles,
} from "./oxlint.base.ts";

export * from "./oxlint.base.ts";

// The type-aware linter starts the content mapper of the `.sql` files only with this switch.
process.env["TSRS_LINT_RUN_EXTERNAL_CODE"] ??= "1";

export function packageRuntimeFiles(name: string, entry: string): string[] {
  const directory = join(import.meta.dirname, "..", name);
  const files = new Set<string>();
  function visit(file: string) {
    if (files.has(file) || file.endsWith(".json")) return;
    files.add(file);
    function follow(name: string) {
      if (name.startsWith(".") || name.startsWith("#"))
        visit(resolveSource(name, file));
    }
    const parsed = parseSync(file, readFileSync(file, "utf8"));
    for (const { entries, moduleRequest } of parsed.module.staticImports) {
      if (entries.length === 0 || entries.some((entry) => !entry.isType))
        follow(moduleRequest.value);
    }
    for (const { entries } of parsed.module.staticExports) {
      for (const entry of entries)
        if (!entry.isType && entry.moduleRequest)
          follow(entry.moduleRequest.value);
    }
    if (parsed.module.dynamicImports.length > 0) {
      new Visitor({
        ImportExpression({ source }) {
          if (source.type !== "Literal" || typeof source.value !== "string")
            throw new Error(
              `Use a literal import in ${file} so lint can follow it.`,
            );
          follow(source.value);
        },
      }).visit(parsed.program);
    }
  }
  visit(join(directory, entry));
  return [...files].map((file) =>
    relative(directory, file).replaceAll("\\", "/"),
  );
}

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

const guardedPrivateMemberModules = [
  "**/packages/query-views/src/obsidian/query-view/obsidian-private/embed-registry.ts",
  "**/packages/query-views/src/obsidian/query-view/block-write.ts",
  "**/packages/pdf-reader/src/obsidian/takeover.ts",
  // They declare the members, name them for the rule, or stand in for them in a test.
  "**/packages/obsidian-kit/src/typings/*.d.ts",
  "**/packages/config/oxlint-plugin-private-api.ts",
  "**/packages/pdf-reader/test/**",
];

const envReadExceptions = [
  {
    file: "packages/search-tokenizer/scripts/build-native.ts",
    key: "ProgramFiles(x86)",
    reason:
      "Windows names this folder ProgramFiles(x86), and @env-spec/parser rejects parentheses in a .env.schema key.",
  },
  {
    file: "packages/e2e/src/walk/request.ts",
    key: "name",
    reason: "A walk step names its WALK_SECRET_<NAME> variable at runtime.",
  },
  {
    file: "packages/e2e/src/walk/walk.ts",
    key: "name",
    reason: "A walk step names its WALK_SECRET_<NAME> variable at runtime.",
  },
];

const envDeclared = envDeclaredOverride(envReadExceptions);

const shippedCode = {
  files: ["**/src/**/*.{ts,tsx,js}"],
  excludeFiles: [
    ...testSupportFiles,
    "**/packages/{config,e2e}/**",
    "**/src/generated/**",
  ],
};

const repoLayer = defineConfig({
  jsPlugins: [
    jsPlugin("oxlint-plugin-build.ts"),
    jsPlugin("oxlint-plugin-db.ts"),
    jsPlugin("oxlint-plugin-imports.ts"),
    jsPlugin("oxlint-plugin-popout-windows.ts"),
    jsPlugin("oxlint-plugin-private-api.ts"),
  ],
  rules: {
    "zotlit-private/host-type-owner": "error",
    "zotlit-build/no-undeclared-env": "error",
    "zotlit-build/no-app-path": "error",
    "zotlit-db/account-user-id": "error",
    "zotlit-imports/narrowest-entry": "error",
    "zotlit-obsidian/no-obsidian-global-at-load": "error",
    "zotlit-obsidian/no-obsidian-sleep": "error",
    "zotlit-types/no-raw-retry-header": "error",
  },
  overrides: [
    ...(envDeclared === undefined ? [] : [envDeclared]),
    {
      // generated sources stay byte-identical to their generator output
      files: ["**/src/generated/**"],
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
      files: ["**/src/core/find/__fixtures__/find.browser.ts"],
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
      excludeFiles: [
        ...testSupportFiles,
        "**/scripts/**",
        "**/packages/e2e/**",
      ],
      jsPlugins: [jsPlugin("oxlint-plugin-search.ts")],
      rules: { "zotlit-search/no-lowercase-match": "error" },
    },
    {
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: testSupportFiles,
      jsPlugins: [jsPlugin("oxlint-plugin-logging.ts")],
      rules: { "zotlit-logging/constant-log-message": "error" },
    },
    {
      ...shippedCode,
      jsPlugins: [
        fileURLToPath(import.meta.resolve("eslint-plugin-no-unsanitized")),
      ],
      rules: {
        "no-unsanitized/method": "error",
        "no-unsanitized/property": "error",
        "no-useless-assignment": "error",
        "preserve-caught-error": "error",
        "typescript/restrict-plus-operands": "error",
      },
    },
    {
      ...shippedCode,
      rules: {
        "zotlit-runtime/no-app-kind-branch": ["error", { reads: HOST_READS }],
        "zotlit-runtime/no-inert-service": [
          "error",
          { services: INERT_SERVICES },
        ],
      },
    },
    {
      files: ["**/scripts/lib/shell/embedded-worker.ts"],
      rules: { "zotlit-build/strict-execution-order": "error" },
    },
    {
      files: ["**/*.{ts,tsx,mts,js,mjs,cjs}"],
      excludeFiles: [
        ...testSupportFiles,
        // They run where no package is installed: a sparse checkout, a workflow with no install step, an installed skill, or before the install.
        "**/scripts/store.ts",
        "**/scripts/models.ts",
        "**/skills/**",
        "**/packages/config/memory-guard.ts",
        // They read the command line as a whole: one passes it on, one records it.
        "**/scripts/mutation-command.ts",
        "**/lib/desktop-slot.ts",
      ],
      jsPlugins: [jsPlugin("oxlint-plugin-arguments.ts")],
      rules: { "zotlit-arguments/yargs": "error" },
    },
    {
      // Each API that one module owns: the rule names its owners.
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: testSupportFiles,
      jsPlugins: [jsPlugin("oxlint-plugin-owners.ts")],
      rules: {
        "zotlit-owners/file-menu": "error",
        "zotlit-owners/library-log-sink": "error",
        "zotlit-owners/cloud-contract-client": "error",
        "zotlit-owners/wasi-shim": "error",
        "zotlit-owners/zotero-server-endpoints": "error",
        "zotlit-owners/companion-route-path": "error",
        "zotlit-owners/local-server-http": "error",
        "zotlit-owners/zotero-writes": "error",
      },
    },
    {
      ...shippedCode,
      jsPlugins: [jsPlugin("oxlint-plugin-owners.ts")],
      rules: {
        "zotlit-owners/vault-file-bytes": "error",
        "zotlit-owners/capacitor-bridge": "error",
      },
    },
    {
      files: ["**/*.{ts,tsx,mts,js,mjs,cjs}"],
      excludeFiles: testSupportFiles,
      jsPlugins: [jsPlugin("oxlint-plugin-owners.ts")],
      rules: { "zotlit-owners/zotero-profile": "error" },
    },
    {
      // An Obsidian update can change or remove these private members, so the guarded modules alone read them and a fix knows where to look. A test or its host stands in for them.
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: testSupportFiles,
      rules: {
        "zotlit-private/guarded-member": [
          "error",
          { modules: guardedPrivateMemberModules },
        ],
      },
    },
  ],
});

export function hostFreeCode(files: string[]): OxlintOverride {
  return {
    files,
    jsPlugins: ["owners", "runtime", "services"].map((name) =>
      jsPlugin(`oxlint-plugin-${name}.ts`),
    ),
    rules: {
      "zotlit-owners/file-menu": "off",
      "zotlit-owners/library-log-sink": "off",
      "zotlit-owners/vault-file-bytes": "off",
      "zotlit-owners/zotero-profile": "off",
      "zotlit-runtime/no-dynamic-module": [
        "error",
        {
          modules: etaModules,
          message:
            "The plugin renders each template: take the rendered text from it.",
        },
      ],
      "zotlit-services/build-runtime-in-tests": "off",
    },
  };
}

export default defineConfig({ extends: [baseConfig, repoLayer] });

export const nonEffectConfig = defineConfig({
  extends: [generalNonEffectConfig, repoLayer],
});
