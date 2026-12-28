import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DummyRuleMap, OxlintOverride } from "oxlint";

import { obsidianHostClasses } from "./oxlint-host-classes.ts";
import type { RestrictedModule } from "./oxlint-plugin-imports.ts";
import { testRules } from "./oxlint-test-rules.ts";
import {
  baseImports,
  etaEngineFix,
  fileSystemAdapterPath,
  itemQuerySchemaPaths,
} from "./oxlint.base.ts";
import type {
  ImportPath,
  ImportPattern,
  ImportRestriction,
  RestrictedImports,
} from "./restrict-imports.ts";
import { restrictImports } from "./restrict-imports.ts";

const plugin = (name: string) => join(import.meta.dirname, name);

export const shadcnLintPlugin = fileURLToPath(
  import.meta.resolve("@shadcn/lint"),
);

export const pluginCodeJsPlugins: string[] = [
  plugin("oxlint-plugin-design.ts"),
  plugin("oxlint-plugin-popout-windows.ts"),
  plugin("oxlint-plugin-menu-sections.ts"),
  plugin("oxlint-plugin-obsidian-css.ts"),
  plugin("oxlint-plugin-private-api.ts"),
  plugin("oxlint-plugin-services.ts"),
  plugin("oxlint-plugin-logging.ts"),
  plugin("oxlint-plugin-effect-style.ts"),
  plugin("oxlint-plugin-keyboard.ts"),
  plugin("oxlint-plugin-obsidian.ts"),
  plugin("oxlint-plugin-imports.ts"),
  shadcnLintPlugin,
];

export const pluginCodeSettings = {
  shadcn: {
    ignoreImports: ["^@zotlit/obsidian-kit/components/obsidian/icon"],
    note: "The rules are in packages/obsidian-kit/DESIGN.md; the components are in packages/obsidian-kit/registry.json.",
  },
};

const semverPath: ImportPath = {
  name: "semver",
  allowTypeImports: true,
  message:
    "Import from semver/functions/<name> to keep unused semver code out of the plugin bundle.",
};

export const hoverPopoverPath: ImportPath = {
  name: "obsidian",
  importNames: ["HoverPopover"],
  allowTypeImports: true,
  message:
    "Extend HoverPopover from @zotlit/obsidian-kit/hover-popover.ts; it cancels Obsidian's popover timers on the window that armed them and keeps a popover in its own window (see policies/hover-popover.md).",
};

export const noticePath: ImportPath = {
  name: "obsidian",
  importNames: ["Notice"],
  allowTypeImports: true,
  message:
    "Show a notice through the Notifier service (@zotlit/obsidian-kit/notifier.ts) in Effect code, and through BaseNotice (@zotlit/obsidian-kit/notice.ts) or toast.promise (@zotlit/obsidian-kit/toast.ts) at a Promise edge (apps/obsidian/policies/ui-seams.md).",
};

const platformFix =
  "Use Platform of @zotlit/obsidian-kit/platform.ts, the one module that reads the platform: it has each member of Obsidian's Platform, and os, electronVersion(), iosVersion(), androidWebViewVersion() and inAppBrowser(). On iOS the user agent names a wrong version.";

export const platformPath: ImportPath = {
  name: "obsidian",
  importNames: ["Platform"],
  allowTypeImports: true,
  message: platformFix,
};

export const registryProviderPath: ImportPath = {
  name: "@effect/atom-react",
  importNames: ["RegistryProvider"],
  message:
    "Provide a registry with ViewRegistryProvider or LocalRegistryProvider (@zotlit/obsidian-kit/view-atoms.ts): RegistryProvider makes its registry with React's scheduler, which picks setImmediate in Electron and can starve the renderer.",
};

export const effectWrapperModules: RestrictedModule[] = [
  {
    files: ["**/packages/plugin-kernel/src/effect.ts"],
    message:
      'Import from "effect": the effectEntry Vite plugin (packages/plugin-kernel/scripts/effect-entry.ts) resolves "effect" to this wrapper.',
  },
  {
    files: ["**/packages/plugin-kernel/src/effect-worker.ts"],
    message:
      'Import from "effect": the effectEntry Vite plugin (packages/plugin-kernel/scripts/effect-entry.ts) resolves "effect" to this wrapper in a Worker.',
  },
  {
    files: [
      "**/packages/plugin-kernel/src/effect-runtime.ts",
      "**/packages/plugin-kernel/src/effect-worker-runtime.ts",
    ],
    message:
      'Import Effect from "effect": the effectEntry Vite plugin (packages/plugin-kernel/scripts/effect-entry.ts) resolves the run functions of Effect to this wrapper.',
  },
  {
    files: ["**/packages/plugin-kernel/src/effect-vitest.ts"],
    message:
      'Import from "@effect/vitest": the effectEntry Vite plugin (packages/plugin-kernel/scripts/effect-entry.ts) resolves "@effect/vitest" to this wrapper in tests.',
  },
];

export const scanPattern: ImportPattern = {
  group: ["**/citation-index/scan.ts", "./scan.ts"],
  importNames: [
    "scanDocumentCitations",
    "scanCitekeyOccurrences",
    "documentWikilinks",
    "maskExclusions",
    "maskWikilinks",
  ],
  message: "Read document citations through the citation parse worker.",
};

/** Only the JavaScript Templates gate grants the consent that compiles a researcher's Eta template or JavaScript field. */
export const javascriptConsentPath = {
  name: "@zotlit/templates/javascript-consent",
  message:
    "Take the JavaScriptConsent from the JavaScript Templates gate of the Template service (packages/notes/src/obsidian/template/service.ts), which alone grants it.",
};

/** Eta compiles a template to JavaScript; only the engine of @zotlit/templates, which takes a JavaScriptConsent, may construct it. */
export const etaEnginePaths = ["eta", "eta/core"].map((name) => ({
  name,
  importNames: ["Eta"],
  message: etaEngineFix,
}));

export const commonImports = restrictImports(baseImports, {
  add: [
    scanPattern,
    javascriptConsentPath,
    ...etaEnginePaths,
    semverPath,
    hoverPopoverPath,
    noticePath,
    platformPath,
    registryProviderPath,
  ],
});

export const effectIndexPath: ImportPath = {
  name: "effect",
  importNames: ["ManagedRuntime", "Scheduler"],
  allowTypeImports: true,
  message:
    "Run Effects with the run functions of Effect from effect instead; they supply the browser scheduler.",
};

export const effectSchedulerPath: ImportPath = {
  name: "effect/Scheduler",
  allowTypeImports: true,
  message:
    "Obsidian scheduling is owned by @zotlit/plugin-kernel/effect-runtime.ts and @zotlit/plugin-kernel/browser-scheduler.ts.",
};

export const effectRuntimePaths: ImportPath[] = [
  effectIndexPath,
  {
    name: "effect/Effect",
    allowTypeImports: true,
    message: "Import Effect from effect.",
  },
  {
    name: "effect/ManagedRuntime",
    allowTypeImports: true,
    message: "Use the Effect entry points from effect for Chromium scheduling.",
  },
  effectSchedulerPath,
];

export const runtimeImports = restrictImports(commonImports, {
  add: effectRuntimePaths,
});

export const readerImports = restrictImports(runtimeImports, {
  add: [
    {
      group: [
        "@zotlit/annotations",
        "@zotlit/annotations/**",
        "@zotlit/citations",
        "@zotlit/citations/**",
        "@zotlit/db",
        "@zotlit/db/**",
        "@zotlit/item-query",
        "@zotlit/item-query/**",
        "@zotlit/library-view",
        "@zotlit/library-view/**",
        "@zotlit/notes",
        "@zotlit/notes/**",
        "@zotlit/protocol",
        "@zotlit/protocol/**",
        "@zotlit/query-views",
        "@zotlit/query-views/**",
        "@zotlit/template-workbench",
        "@zotlit/template-workbench/**",
        "@zotlit/zotero-reads",
        "@zotlit/zotero-reads/**",
        "@zotlit/zotero-types",
        "@zotlit/zotero-types/**",
        "@zotlit/plugin-shell/obsidian/platform.ts",
      ],
      message:
        "ZotLit Reader works without Zotero: it composes platformBase, and ZotLit adds its Zotero features through the reader's extensions.",
    },
  ],
});

/** The tooltip and menu rules of UI that Obsidian hosts (policies/tooltips.md, the obsidian-actions skill). */
export const uiSeamRules: DummyRuleMap = {
  "zotlit-design/tooltip-attrs": "error",
  "zotlit-design/container-name": "error",
  "zotlit-menu/item-look": "error",
  "zotlit-menu/sync-construction": "error",
  "zotlit-menu/anchor-to-control": "error",
  "zotlit-menu/raised-menu-sections": "error",
};

export function pluginCodeRules(imports: RestrictedImports): DummyRuleMap {
  return {
    "effecttsgo/global-console": "error",
    "effecttsgo/global-console-in-effect": "error",
    "zotlit-obsidian/no-cross-window-instanceof": "error",
    "zotlit-obsidian/no-global-resize-observer": "error",
    "zotlit-obsidian/no-html-popover": "error",
    "zotlit-keyboard/no-layer-check": "error",
    "zotlit-menu/no-literal-section": "error",
    ...uiSeamRules,
    "zotlit-services/service-tag-id": "error",
    "zotlit-services/no-plain-service-adapters": "error",
    "zotlit-services/no-hand-subscribe": "error",
    "zotlit-services/query-observer-owner": "error",
    "zotlit-services/family-key": "error",
    "zotlit-services/cli-command-registration": "error",
    "zotlit-effect-style/no-tacit": "error",
    "zotlit-css/native-control-layout": "error",
    "shadcn/no-restyle": ["error", { allow: ["layout"] }],
    "shadcn/no-raw-colors": "error",
    "shadcn/no-arbitrary-values": [
      "error",
      {
        allow: ["layout", "transition-*", "*-[calc(*", "[--*"],
      },
    ],
    "shadcn/no-inline-styles": "error",
    "shadcn/no-unknown-classes": [
      "error",
      {
        allow: ["zt-*", ...obsidianHostClasses],
      },
    ],
    "shadcn/require-static-classes": "error",
    "no-restricted-imports": ["error", imports],
    "zotlit-imports/no-restricted-module": [
      "error",
      { modules: effectWrapperModules },
    ],
  };
}

const TESTS = [
  "**/*.test.{ts,tsx}",
  "**/*.bench.ts",
  "**/*.browser-test.ts",
  "**/__fixtures__/**",
  "**/__fixtures__.ts",
];

/** No plugin bundle holds a test, so it can reach the engines, the Effect runtime, the schema and the file-system adapter. */
const testAllowances: ImportRestriction[] = [
  scanPattern,
  javascriptConsentPath,
  ...etaEnginePaths,
  ...effectRuntimePaths,
  ...itemQuerySchemaPaths,
  fileSystemAdapterPath,
];

export const pluginTestImports = restrictImports(runtimeImports, {
  allow: testAllowances,
});

/** `obsidianmd/platform` reports `navigator.userAgent`, but not `const { userAgent } = navigator`. */
const platformProperties = [
  "userAgent",
  "userAgentData",
  "appVersion",
  "Capacitor",
].map((property) => ({ property, message: platformFix }));

const OBSIDIAN_GUIDELINE_RULES: DummyRuleMap = {
  "no-restricted-properties": ["error", ...platformProperties],
  // zotlit-runtime/no-node-builtin checks Node imports by runtime zone.
  "obsidianmd/no-nodejs-modules": "off",
  "obsidianmd/rule-custom-message": [
    "error",
    {
      "no-console": {
        messages: {
          "Unexpected console statement. Only these console methods are allowed: warn, error, debug.":
            "Avoid unnecessary logging to console. See https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines#Avoid+unnecessary+logging+to+console",
        },
        options: [{ allow: ["warn", "error", "debug"] }],
      },
      "no-new-func": {
        messages: {
          "The Function constructor is eval":
            "Using the `Function` constructor is dangerous because it executes arbitrary code, similar to `eval()`",
        },
      },
    },
  ],
  "obsidianmd/commands/no-command-in-command-id": "error",
  "obsidianmd/commands/no-command-in-command-name": "error",
  "obsidianmd/commands/no-default-hotkeys": "error",
  "obsidianmd/commands/no-plugin-id-in-command-id": "error",
  "obsidianmd/commands/no-plugin-name-in-command-name": "error",
  "obsidianmd/settings-tab/no-manual-html-headings": "error",
  "obsidianmd/settings-tab/no-problematic-settings-headings": "error",
  "obsidianmd/settings-tab/require-display": "error",
  "obsidianmd/settings-tab/prefer-setting-definitions": "error",
  "obsidianmd/settings-tab/prefer-update-over-display": "error",
  "obsidianmd/settings-tab/no-deprecated-display": "error",
  "obsidianmd/vault/iterate": "error",
  "obsidianmd/detach-leaves": "error",
  "obsidianmd/editor-drop-paste": "error",
  "obsidianmd/hardcoded-config-path": "error",
  "obsidianmd/no-forbidden-elements": "error",
  "obsidianmd/no-global-this": "error",
  "obsidianmd/no-manifest-version": "error",
  "obsidianmd/no-restricted-globals": "error",
  "obsidianmd/no-save-data": "error",
  "obsidianmd/no-sample-code": "error",
  "obsidianmd/no-tfile-tfolder-cast": "error",
  "obsidianmd/no-static-styles-assignment": "error",
  "obsidianmd/object-assign": "error",
  "obsidianmd/platform": "error",
  "obsidianmd/prefer-get-language": "error",
  "obsidianmd/prefer-abstract-input-suggest": "error",
  "obsidianmd/prefer-file-manager-trash-file": "error",
  "obsidianmd/prefer-window-timers": "error",
  "obsidianmd/prefer-active-doc": "off",
  "obsidianmd/regex-lookbehind": ["error", { isDesktopOnly: false }],
  "obsidianmd/sample-names": "error",
};

export function obsidianGuidelines(): OxlintOverride {
  return {
    files: ["src/**"],
    excludeFiles: [
      "src/**/*.test.{ts,tsx}",
      "src/**/*.bench.ts",
      "src/**/*.browser-test.ts",
      "src/**/__fixtures__/**",
      "src/**/__fixtures__.ts",
      "src/**/__mocks__/**",
    ],
    rules: OBSIDIAN_GUIDELINE_RULES,
  };
}

export function pluginCodeOverrides({
  testAllow = [],
  services = ["src/services/**"],
  imports = runtimeImports,
}: {
  /** Restrictions of `imports` that the tests of this package lift. */
  testAllow?: readonly ImportRestriction[];
  services?: string[];
  imports?: RestrictedImports;
} = {}): OxlintOverride[] {
  return [
    {
      // Desktop files run where the vault has a folder on disk.
      files: ["src/desktop/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(imports, { allow: [fileSystemAdapterPath] }),
        ],
      },
    },
    obsidianGuidelines(),
    {
      files: ["src/**"],
      rules: { "zotlit-services/worker-rpc": "error" },
    },
    {
      // A test double of a view or a modal renders no zt: utilities, and a test sets the theme variables of Obsidian.
      files: ["src/**"],
      excludeFiles: [
        "src/**/*.test.{ts,tsx}",
        "src/**/__fixtures__/**",
        "src/**/__fixtures__.ts",
        "src/**/__mocks__/**",
      ],
      rules: {
        "zotlit-css/no-hidden-attribute": "error",
        "zotlit-css/style-property": "error",
        "zotlit-css/ui-root": "error",
      },
    },
    {
      files: ["src/**"],
      rules: { "zotlit-logging/effect-logging-only": "error" },
    },
    {
      files: ["src/**"],
      excludeFiles: ["src/**/*.test.{ts,tsx}"],
      rules: { "zotlit-errors/no-message-match": "error" },
    },
    ...testRules.pluginCode,
    {
      files: ["src/**"],
      excludeFiles: ["**/*.test.{ts,tsx}"],
      rules: {
        "zotlit-services/interrupt-predicate": "error",
        "zotlit-services/join-forked": "error",
        "zotlit-services/layer-stream-consumer": "error",
        "zotlit-services/scope-closed": "error",
      },
    },
    {
      files: ["src/**"],
      excludeFiles: [
        "**/*.test.{ts,tsx}",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
        "**/__mocks__/**",
      ],
      rules: {
        "zotlit-services/obsidian-capabilities": "error",
        "zotlit-services/layer-name": "error",
        "zotlit-services/no-signal-in-effect-api": "error",
        "zotlit-services/service-method-span": "error",
      },
    },
    {
      // A test double needs no span; Effect.fn spans matter in plugin code. A menu that a test builds needs no icon.
      files: TESTS,
      rules: {
        "effecttsgo/effect-fn-opportunity": "off",
        "zotlit-menu/item-look": "off",
      },
    },
    {
      files: ["src/**"],
      rules: { "zotlit-services/no-nanoevents": "error" },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      // Tests, test support and benchmarks hold no plugin runtime.
      excludeFiles: [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.browser-test.ts",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
        "**/__mocks__/**",
        "**/*.bench.ts",
      ],
      rules: { "zotlit-services/no-default-runtime": "error" },
    },
    {
      files: services,
      excludeFiles: [
        "**/*.test.{ts,tsx}",
        "**/*.browser-test.ts",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
      ],
      rules: { "zotlit-services/scoped-runner": "error" },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      excludeFiles: [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.browser-test.ts",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
        "**/__mocks__/**",
        // Benchmarks measure wall time on purpose.
        "**/*.bench.ts",
      ],
      rules: { "zotlit-services/clock-time": "error" },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      rules: { "zotlit-services/temporal-in-effect": "error" },
    },
    {
      files: ["src/views/**", "src/components/**", "src/**/*.tsx"],
      rules: { "zotlit-obsidian/no-global-timer": "error" },
    },
    {
      files: ["src/**"],
      // Tests keep the timers that their fakes replace.
      excludeFiles: [
        "**/*.test.{ts,tsx}",
        "**/*.browser-test.ts",
        "**/__fixtures__/**",
        "**/__fixtures__.{ts,tsx}",
        "**/__mocks__/**",
      ],
      rules: {
        "zotlit-obsidian/no-global-timer": "error",
        "zotlit-obsidian/no-timer-yield": "error",
      },
    },
    {
      files: ["src/**/*.tsx"],
      rules: {
        "zotlit-css/no-obsidian-class": "error",
        "zotlit-css/no-setting-in-react": "error",
      },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      excludeFiles: [
        "**/*.test.{ts,tsx}",
        "**/*.browser-test.ts",
        "**/__fixtures__/**",
        "**/__fixtures__.{ts,tsx}",
        "**/__mocks__/**",
      ],
      rules: {
        "zotlit-css/class-in-cn": "error",
        "zotlit-css/no-ancestor-has-variant": "error",
        "zotlit-css/no-open-has-argument": "error",
        "zotlit-css/no-raw-inset": "error",
      },
    },
    {
      // Tests and configs, which no plugin bundle holds.
      files: [
        "src/**/*.{test,spec}.{ts,tsx,js,jsx}",
        "*.{config,setup}.{ts,js,mjs,cjs}",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(imports, {
            allow: [...testAllowances, ...testAllow],
          }),
        ],
      },
    },
  ];
}
