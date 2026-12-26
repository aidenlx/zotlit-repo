import type { Plugin, ResolvedConfig } from "vite";

import type { CompileOptions } from "./compiler.ts";
import { compile, resolveCompilePaths } from "./compiler.ts";

export type ObsidianI18nViteOptions = Omit<CompileOptions, "root">;

export function obsidianI18n(options: ObsidianI18nViteOptions = {}): Plugin {
  let config: ResolvedConfig | undefined;

  return {
    name: "obsidian-i18n",
    config(userConfig) {
      if (!userConfig.build?.watch) return;
      const { outputDirectory } = resolveCompilePaths({
        ...options,
        root: userConfig.root,
      });
      return { build: { watch: { exclude: [`${outputDirectory}/**`] } } };
    },
    configResolved(resolvedConfig) {
      config = resolvedConfig;
    },
    async buildStart() {
      const result = await compile({ ...options, root: config?.root });
      for (const watchPath of result.watchPaths) {
        this.addWatchFile(watchPath);
      }
      if (result.warnings.length > 0) this.warn(result.warnings.join("\n"));
    },
  };
}
