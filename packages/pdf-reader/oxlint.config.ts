import { defineConfig } from "oxlint";

import baseConfig, {
  promiseBridge,
  jsPlugin,
  nodeAllowed,
  baseImports,
  hostFreeCode,
  hostFreeImports,
} from "@zotlit/config/oxlint";
import { readerSettings } from "@zotlit/config/oxlint-package-writing";
import {
  noticePath,
  obsidianGuidelines,
  platformPath,
  registryProviderPath,
  uiSeamRules,
} from "@zotlit/config/oxlint-plugin-code";
import { testRules } from "@zotlit/config/oxlint-test-rules";
import { restrictImports } from "@zotlit/config/restrict-imports";

const hostAgnostic =
  "The reader core imports @zotlit/pdfjs, @zotlit/pdf-structure, @zotlit/ui and @zotlit/config/regex, and no other ZotLit package. Reach the host through ReaderHost (src/core/host.ts), and put the import in an adapter such as src/obsidian/.";

const zotlitPackagesExcept = (allowed: string[]) => ({
  group: [
    "@zotlit/**",
    ...allowed.flatMap((name) => [`!${name}`, `!${name}/**`]),
  ],
  message: hostAgnostic,
});

const CORE_PACKAGES = [
  "@zotlit/pdfjs",
  "@zotlit/pdf-structure",
  "@zotlit/ui",
  "@zotlit/config/regex",
];
const otherPackages = zotlitPackagesExcept(CORE_PACKAGES);
const obsidianBan = {
  name: "obsidian",
  message:
    "The reader core runs outside Obsidian too. Reach the host through ReaderHost (src/core/host.ts), such as `report` for a failure, `menu`, `popover`, `sheet`, `icon` and `platform`, and put the import in an adapter such as src/obsidian/.",
};
const obsidianObjectRules = [
  "obsidianmd/commands/no-command-in-command-id",
  "obsidianmd/commands/no-command-in-command-name",
  "obsidianmd/commands/no-default-hotkeys",
  "obsidianmd/commands/no-plugin-id-in-command-id",
  "obsidianmd/commands/no-plugin-name-in-command-name",
  "obsidianmd/detach-leaves",
  "obsidianmd/editor-drop-paste",
  "obsidianmd/no-manifest-version",
  "obsidianmd/no-sample-code",
  "obsidianmd/no-save-data",
  "obsidianmd/no-tfile-tfolder-cast",
  "obsidianmd/prefer-file-manager-trash-file",
  "obsidianmd/settings-tab/no-deprecated-display",
  "obsidianmd/settings-tab/no-manual-html-headings",
  "obsidianmd/settings-tab/no-problematic-settings-headings",
  "obsidianmd/settings-tab/prefer-setting-definitions",
  "obsidianmd/settings-tab/prefer-update-over-display",
  "obsidianmd/settings-tab/require-display",
  "obsidianmd/vault/iterate",
  "zotlit-menu/anchor-to-control",
  "zotlit-menu/item-look",
  "zotlit-menu/raised-menu-sections",
  "zotlit-menu/sync-construction",
  "zotlit-private/guarded-member",
];
const readerRegistryPath = {
  ...registryProviderPath,
  message:
    "Give `registry` of makeReaderAtoms (src/core/state/atoms.ts) to RegistryContext.Provider, as src/core/chrome/root.tsx does: RegistryProvider makes its registry with React's scheduler, which picks setImmediate in Electron and can starve the renderer.",
};
const readerPlatform =
  "The reader takes the platform from the plugin that registers it: read layer.platform (ReaderPlatform in src/obsidian/layer.ts), or ReaderHost.platform (src/core/host.ts) in the core.";
const readerPlatformPath = { ...platformPath, message: readerPlatform };
const readerState =
  "Reader state lives in effect/reactivity atoms (src/core/state/atoms.ts), and a synchronous state holder is a plain class, as Emitter, PageRegistry, Motion and FindSession are.";
const stateStores = [
  {
    name: "effect",
    importNames: [
      "MutableRef",
      "Ref",
      "SubscriptionRef",
      "SynchronizedRef",
      "TxRef",
      "TxSubscriptionRef",
    ],
    allowTypeImports: true,
    message: readerState,
  },
  {
    group: [
      "effect/MutableRef",
      "effect/Ref",
      "effect/SubscriptionRef",
      "effect/SynchronizedRef",
      "effect/TxRef",
      "effect/TxSubscriptionRef",
      "@preact/signals",
      "@preact/signals/**",
      "@preact/signals-core",
      "@preact/signals-core/**",
    ],
    allowTypeImports: true,
    message: readerState,
  },
];
const baseUi = {
  group: ["@base-ui/react", "@base-ui/react/**"],
  message:
    "A part of Base UI gets its zpr: skin in src/core/chrome/ui/, for tabs, a segmented control and a tool bar only (packages/pdf-reader/DESIGN.md, Choose a control). Import that part.",
};
// The reader's Obsidian code shows notices through BaseNotice and gets its atom registries from obsidian-kit, as plugin code does.
const readerImports = restrictImports(baseImports, {
  add: [noticePath, readerPlatformPath, registryProviderPath, baseUi],
});
const obsidianImports = restrictImports(readerImports, { add: stateStores });
const coreImports = restrictImports(hostFreeImports, {
  allow: [noticePath, readerPlatformPath, registryProviderPath],
  add: [obsidianBan, readerRegistryPath, otherPackages, baseUi, ...stateStores],
});

export default defineConfig({
  extends: [baseConfig],
  settings: readerSettings,
  jsPlugins: [
    jsPlugin("oxlint-plugin-obsidian.ts"),
    jsPlugin("oxlint-plugin-obsidian-css.ts"),
    jsPlugin("oxlint-plugin-popout-windows.ts"),
    jsPlugin("oxlint-plugin-design.ts"),
    jsPlugin("oxlint-plugin-menu-sections.ts"),
    "./lint/oxlint-plugin.ts",
  ],
  overrides: [
    ...testRules.effectPlugin,
    ...testRules.pluginCode,
    // The disposal signal races the Promises of pdf.js tasks.
    promiseBridge(["src/core/engine/engine.ts"]),
    // Build scripts, lint rules and test support run in Node.
    nodeAllowed(["build/**", "lint/**", "test/**"]),
    obsidianGuidelines({ platformMessage: readerPlatform }),
    {
      // The reader core makes its one registry with its own scheduleBrowserTask (src/core/internal/scheduler.ts).
      files: ["src/core/state/atoms.ts"],
      jsPlugins: [jsPlugin("oxlint-plugin-services.ts")],
      rules: { "zotlit-services/atom-registry-make": "off" },
    },
    {
      files: ["src/obsidian/**"],
      rules: {
        "no-restricted-imports": ["error", obsidianImports],
        "zotlit-css/no-hidden-attribute": "error",
      },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      rules: {
        "zotlit-css/no-ancestor-has-variant": "error",
        "zotlit-css/no-open-has-argument": "error",
        "zotlit-obsidian/no-cross-window-instanceof": "error",
        "zotlit-obsidian/no-html-popover": "error",
        "zotlit-reader/zpr-prefix": "error",
      },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      excludeFiles: ["src/**/*.test.{ts,tsx}", "src/**/__fixtures__/**"],
      rules: {
        "zotlit-css/no-raw-inset": "error",
        "zotlit-reader/no-raw-color": "error",
      },
    },
    {
      // The reader shows Obsidian's tooltips and menus.
      files: ["src/**/*.{ts,tsx}"],
      excludeFiles: ["src/**/*.test.{ts,tsx}"],
      rules: uiSeamRules,
    },
    {
      files: ["src/core/**/*.tsx"],
      rules: {
        "zotlit-css/no-obsidian-class": "error",
      },
    },
    hostFreeCode(["src/core/**"]),
    {
      // The case of each of these rules needs a value or a type of obsidian, and the core can import neither.
      files: ["src/core/**"],
      rules: Object.fromEntries(
        obsidianObjectRules.map((rule) => [rule, "off"]),
      ),
    },
    {
      files: ["src/core/chrome/native/**"],
      rules: { "zotlit-css/no-obsidian-class": "off" },
    },
    {
      files: ["src/core/**/*.{ts,tsx}"],
      excludeFiles: ["src/**/*.test.{ts,tsx}", "src/**/__fixtures__/**"],
      rules: { "zotlit-reader/class-token": "error" },
    },
    {
      files: ["src/core/**"],
      rules: {
        "no-restricted-imports": ["error", coreImports],
      },
    },
    {
      files: ["src/core/chrome/ui/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(coreImports, { allow: [baseUi] }),
        ],
      },
    },
    {
      files: ["src/core/**/*.{ts,tsx}"],
      excludeFiles: [
        "**/*.test.ts",
        "**/__fixtures__/**",
        // The scheduler runs each flow on readerServices.
        "src/core/internal/scheduler.ts",
        // DocumentLifetime owns the document Scopes and the public waiters that live across them.
        "src/core/document/lifetime.ts",
        // The engine outlives each document; a load runs under the caller's signal and the engine's disposal signal.
        "src/core/engine/engine.ts",
      ],
      rules: { "zotlit-reader/document-scope": "error" },
    },
    {
      // Core tests run in Electron through the test launcher.
      files: ["src/core/**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(coreImports, {
            allow: [otherPackages],
            add: [
              zotlitPackagesExcept([
                ...CORE_PACKAGES,
                "@zotlit/scripts",
                "@zotlit/electron-renderer",
              ]),
            ],
          }),
        ],
      },
    },
  ],
});
