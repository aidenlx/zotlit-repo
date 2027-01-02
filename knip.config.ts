import { compile } from "@tailwindcss/node";
import type { KnipConfig } from "knip";

import { sqlModule } from "./packages/config/sql-module.ts";

const config = {
  include: ["files", "exports", "types", "enumMembers"],
  compilers: {
    // Knip does not run the content mapper, whose types import JsonText and SqlValue.
    sql: (_text: string, path: string) =>
      `${sqlModule(path)}import type { JsonText, SqlValue } from "@zotlit/sqlite";`,
  },
  asyncCompilers: {
    css: async (text: string, path: string) => {
      const dependencies: string[] = [];
      await compile(text, {
        base: path.slice(0, path.lastIndexOf("/")),
        from: path,
        onDependency: (dependency) => dependencies.push(dependency),
      }).catch(() => undefined);
      return dependencies
        .map((dependency) => `import ${JSON.stringify(dependency)};`)
        .join("\n");
    },
  },
  ignoreExportsUsedInFile: true,
  ignoreIssues: {
    // It has the exports of @effect/vitest.
    "packages/plugin-kernel/src/effect-vitest.ts": ["exports"],
    // Stubs that a test or a browser trial loads in place of the real modules.
    "packages/annotations/src/__fixtures__/excerpt-image/renderer-{hash,host}.ts":
      ["exports"],
    // The Electron renderer suite bundles a trial by its path and calls run().
    "packages/annotations/src/**/__fixtures__/*.browser.ts": ["exports"],
    // workerd loads the worker, and its test aliases "vitest" to the stand-in.
    "packages/sqlite/src/__fixtures__/workerd/{worker,vitest}.ts": ["exports"],
  },
  workspaces: {
    ".": {
      entry: [
        "*.{js,ts}",
        "skills/*/evals/*.test.mjs",
        ".agents/skills/**/*.mjs",
        ".claude/skills/**/*.mjs",
      ],
    },
    ".agents/skills/obsidian-debug-mobile": { entry: ["scripts/*.mjs"] },
    "apps/obsidian": {
      entry: [
        "src/zt-main.ts!",
        "src/services/*/worker.ts!",
        "scripts/**/*.ts",
        "vitest.*.ts",
        "vitest.setup.js",
      ],
    },
    "packages/plugin-kernel": {
      entry: [
        "src/effect.ts",
        "src/effect-runtime.ts",
        "src/effect-worker.ts",
        "src/effect-worker-runtime.ts",
        "src/effect-vitest.ts",
        "scripts/**/*.ts",
      ],
      includeEntryExports: true,
    },
    "packages/obsidian-kit": {
      includeEntryExports: true,
    },
    "packages/obsidian-desktop": {
      includeEntryExports: true,
    },
    "packages/obsidian-mobile": {
      includeEntryExports: true,
    },
    "packages/zotero-reads": {
      entry: ["scripts/*.ts!"],
      includeEntryExports: true,
    },
    "packages/plugin-services": {
      includeEntryExports: true,
    },
    "packages/annotations": {
      includeEntryExports: true,
    },
    "packages/citations": {
      includeEntryExports: true,
    },
    "packages/notes": {
      includeEntryExports: true,
    },
    "packages/template-workbench": {
      includeEntryExports: true,
      // Lezer generates it.
      ignore: ["src/core/language/eta-parser.terms.ts"],
    },
    "packages/query-views": {
      includeEntryExports: true,
    },
    "packages/library-view": {
      includeEntryExports: true,
    },
    "packages/account": {
      includeEntryExports: true,
    },
    "packages/plugin-messages": {
      // The facade exports the full catalog.
      ignore: ["generated/**"],
    },
    "packages/reader-messages": {
      // The facade exports the full catalog.
      ignore: ["generated/**"],
    },
    "apps/zotero": {
      entry: [
        "src/bootstrap.ts!",
        "src/main.ts!",
        "src/prefs/pane/scenes.tsx",
        "scripts/**/*.ts",
        "vite.config.ts",
        "vite.serve.config.ts",
      ],
      // The serve config stops without a machine-local .env file.
      vite: false,
    },
    "packages/db": {
      entry: ["scripts/*.ts!"],
      includeEntryExports: true,
      // The statements read a view by its name, and no module imports it.
      ignore: ["src/views/*.sql"],
    },
    "packages/pdf-reader": {
      entry: [
        "src/core/index.ts",
        "src/obsidian/index.ts",
        "src/pdfjs.ts",
        "src/**/*.browser.ts",
        "test/host.ts",
        "build/*.ts",
        "scripts/*.ts",
        // build/build-css.ts reads these from disk.
        "src/core/styles/*.css",
        "src/obsidian/*.css",
      ],
    },
    "packages/scripts": {
      entry: ["scripts/*.ts"],
    },
    "packages/sqlite": {
      entry: [
        "src/__fixtures__/workerd/worker.ts",
        "src/__fixtures__/workerd/vitest.ts",
      ],
      includeEntryExports: true,
    },
    "apps/cloud-replica": {
      entry: ["src/index.ts!", "src/__fixtures__/worker.ts", "scripts/*.ts"],
    },
    "packages/page-store": {
      entry: [
        "src/__fixtures__/workerd/worker.ts",
        "src/__fixtures__/workerd/vitest.ts",
      ],
    },
    "packages/resource-pack": {
      // The Electron renderer suite bundles these.
      entry: ["src/**/*.browser.ts"],
    },
    "apps/resources": {
      entry: ["scripts/*.ts"],
    },
    "apps/reader-pack": {
      entry: ["scripts/*.ts"],
    },
    "packages/e2e": {
      entry: [
        "src/**/*.e2e.ts",
        "src/query-measure.ts",
        "src/reader-bench/session.ts",
        "src/walk/cli.ts",
        "src/walk/host.ts",
        "src/docs-walks/docs-walk-setup.ts",
        "src/docs-walks/clip-encode.ts",
        "src/mobile/mobile-setup.ts",
        "src/ios-reader/ios-reader-setup.ts",
        "src/ios-reader/evidence.ts",
        "src/ios-reader/page/main.ts",
      ],
    },
  },
} satisfies KnipConfig;

// With `--production`, knip starts only at package exports and at entries that
// end in `!`, and it leaves out the files that `vitest.entry` names.
export default ({ production }: { production?: boolean }): KnipConfig =>
  production
    ? {
        ...config,
        ignoreWorkspaces: ["packages/{cloud-testing,db-testing,e2e,scripts}"],
        vitest: { entry: ["**/*.{test,bench}.ts", "**/__fixtures__/**"] },
      }
    : config;
