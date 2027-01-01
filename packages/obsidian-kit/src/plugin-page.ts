/**
 * Opens the plugin's page in Obsidian's community browser; build each such link with it.
 * With no `vault`, desktop Obsidian opens the page in the vault window that last had focus.
 */
export const showPluginPage = (id: string, vault?: string): string =>
  `obsidian://show-plugin?${new URLSearchParams(vault === undefined ? { id } : { vault, id }).toString()}`;

export type PluginSource =
  | { readonly from: "community-directory" }
  | {
      readonly from: "brat";
      readonly repository: string;
      readonly installSteps: string;
    }
  | { readonly from: "pack-install" };

export type ZotlitPluginId =
  | "zotlit"
  | "zotlit-reader"
  | "zotlit-resources"
  | "zotlit-reader-pack"
  | "zotlit-pandoc";

export const PLUGIN_SOURCES: Record<ZotlitPluginId, PluginSource> = {
  zotlit: { from: "community-directory" },
  "zotlit-reader": {
    from: "brat",
    repository: "aidenlx/zotlit-reader",
    installSteps: "/docs/how-to/read-pdfs-in-zotlit-reader#install",
  },
  "zotlit-resources": { from: "pack-install" },
  "zotlit-reader-pack": { from: "pack-install" },
  "zotlit-pandoc": { from: "pack-install" },
};

export const isListed = (id: ZotlitPluginId): boolean =>
  PLUGIN_SOURCES[id].from === "community-directory";
