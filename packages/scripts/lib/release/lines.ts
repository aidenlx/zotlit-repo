import type { PublishedPluginName } from "#shell/plugins";

export const RELEASE_LINES = ["beta", "stable"] as const;

export type ReleaseLine = (typeof RELEASE_LINES)[number];

export function releaseLine(version: string): ReleaseLine {
  return version.split("+")[0]!.includes("-") ? "beta" : "stable";
}

export const PUBLISH_BRANCH = {
  beta: "beta",
  stable: "main",
} as const satisfies Record<ReleaseLine, string>;

export const DOCS_SITE_URL = {
  beta: "https://beta.zotlit.com",
  stable: "https://zotlit.com",
} as const satisfies Record<ReleaseLine, string>;

export const CLOUD_LINE = {
  beta: "beta",
  stable: null,
} as const satisfies Record<ReleaseLine, string | null>;

export function cloudLineOf(
  plugin: PublishedPluginName,
  line: ReleaseLine,
): string | null {
  return plugin === "desktop" ? CLOUD_LINE[line] : null;
}

export function releaseBuildEnv(
  plugin: PublishedPluginName,
  line: ReleaseLine,
): { DOCS_SITE_URL: string; ZOTLIT_CLOUD_LINE: string } {
  return {
    DOCS_SITE_URL: DOCS_SITE_URL[line],
    ZOTLIT_CLOUD_LINE: cloudLineOf(plugin, line) ?? "",
  };
}

export const PRODUCTS = {
  obsidian: {
    app: "apps/obsidian",
    tagPrefix: "",
    plugin: "desktop",
    publish: true,
  },
  zotero: { app: "apps/zotero", tagPrefix: "zt-", publish: true },
  reader: {
    app: "apps/reader",
    tagPrefix: "reader-",
    plugin: "reader",
    publish: true,
  },
  resources: {
    app: "apps/resources",
    tagPrefix: "resources-",
    plugin: "resources",
    publish: true,
  },
  pandoc: {
    app: "apps/pandoc-pack",
    tagPrefix: "pandoc-",
    plugin: "pandoc",
    publish: false,
  },
} as const satisfies Record<
  string,
  {
    app: string;
    tagPrefix: string;
    plugin?: PublishedPluginName;
    publish: boolean;
  }
>;

export type Product = keyof typeof PRODUCTS;

/** The pack products, by their name in a sentence. A release with ZotLit takes each on ZotLit's line. */
export const PACKS = {
  resources: "Resource Pack",
  pandoc: "Pandoc Pack",
} as const satisfies Partial<Record<Product, string>>;

export type PackProduct = keyof typeof PACKS;

export function releaseTag(product: Product, version: string): string {
  return `${PRODUCTS[product].tagPrefix}${version}`;
}
