import type { App } from "obsidian";

export type HostAppParts = Pick<App, "vault" | "metadataCache" | "workspace">;

export function hostAppParts(app: object): HostAppParts {
  return app as HostAppParts;
}
