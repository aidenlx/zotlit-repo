import type { App } from "obsidian";

import type { EmbedRegistry, ViewRegistry } from "#/obsidian/private.ts";

/** An Obsidian app that holds only the private view and embed registries. */
export function registryApp(registries: {
  readonly viewRegistry: ViewRegistry;
  readonly embedRegistry: EmbedRegistry;
}): App {
  return Object.assign({} satisfies Partial<App> as App, registries);
}
