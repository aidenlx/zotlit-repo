import { defineConfig } from "oxlint";

import baseConfig, {
  dateGlobals,
  preactPresetPath,
  promiseBridge,
} from "@zotlit/config/oxlint";
import {
  hoverPopoverPath,
  noticePath,
  platformPath,
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  registryProviderPath,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    // Obsidian modals answer through callbacks that a Promise-returning API awaits.
    promiseBridge(["src/modal-answer.ts"]),
    // The view runner returns a Promise to the Obsidian view lifecycle.
    promiseBridge(["src/view-runner.ts"]),
    ...pluginCodeOverrides(),
    {
      // The kit components own the look that call sites may not restyle (DESIGN.md).
      files: ["src/components/**"],
      rules: {
        "shadcn/no-restyle": "off",
        "shadcn/require-static-classes": "off",
        "zotlit-css/native-control-layout": "off",
      },
    },
    {
      // The capability tags themselves read the App.
      files: ["src/obsidian-*.ts"],
      rules: { "zotlit-services/obsidian-capabilities": "off" },
    },
    {
      // The wrappers hand Obsidian's own control classes to the rest of the plugin.
      files: ["src/components/obsidian/**"],
      rules: {
        "zotlit-css/no-obsidian-class": "off",
        "shadcn/no-unknown-classes": "off",
        // An icon or a slider sets the variables of Obsidian's own control.
        "zotlit-css/style-property": "off",
      },
    },
    {
      // The base popovers render nothing; each subclass or caller marks its own root.
      files: [
        "src/hover-popover.ts",
        "src/singleton-hover-popover.ts",
        "src/pinned-hover-popover.ts",
      ],
      rules: { "zotlit-css/ui-root": "off" },
    },
    {
      // The one module that wraps Obsidian's popover itself.
      files: ["src/hover-popover.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, { allow: [hoverPopoverPath] }),
        ],
      },
    },
    {
      // LocalRegistryProvider passes scheduleBrowserTask to the one RegistryProvider.
      files: ["src/view-atoms.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, { allow: [registryProviderPath] }),
        ],
      },
    },
    {
      // BaseNotice is the one class that extends Obsidian's Notice.
      files: ["src/notice.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, { allow: [noticePath] }),
        ],
      },
    },
    {
      // The one module that reads the platform.
      files: ["src/platform.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, { allow: [platformPath] }),
        ],
        "no-restricted-globals": ["error", dateGlobals],
        "no-restricted-properties": "off",
        "obsidianmd/platform": "off",
      },
    },
    {
      files: ["vitest.preset.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, { allow: [preactPresetPath] }),
        ],
      },
    },
    {
      files: ["src/keyboard-height.ts"],
      rules: { "zotlit-css/no-raw-inset": "off" },
    },
    {
      // requestUrl gives no range of a local file, and a read serves every window.
      files: ["src/obsidian-vault-file.ts"],
      rules: {
        "obsidianmd/no-restricted-globals": "off",
        "obsidianmd/prefer-window-timers": "off",
        "zotlit-obsidian/no-global-timer": "off",
      },
    },
    {
      files: ["src/disposables.ts"],
      rules: { "zotlit-obsidian/no-global-timer": "off" },
    },
  ],
});
