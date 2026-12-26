import { resolveLocale } from "@zotlit/obsidian-i18n";
import { catalog } from "@zotlit/plugin-messages/catalog.ts";

const ALIASES = { zh: "zh-CN" } as const;

export function resolvePluginLocale(language: string): string {
  return resolveLocale(language, catalog, ALIASES);
}
