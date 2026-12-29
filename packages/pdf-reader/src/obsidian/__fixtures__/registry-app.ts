import type { App } from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { EmbedRegistry, ViewRegistry } from "#/obsidian/private.ts";

/** An Obsidian app that holds only the private view and embed registries. */
export function registryApp(registries: {
  readonly viewRegistry: ViewRegistry;
  readonly embedRegistry: EmbedRegistry;
}): App {
  return stubService<App & typeof registries>("App", registries);
}
