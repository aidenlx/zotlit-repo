/** The data packs that ZotLit reads, each an Obsidian plugin of its own. A feature names the pack that holds its entry. */
export const PACKS = {
  core: {
    id: "zotlit-resources",
    name: "ZotLit Resource Pack",
    noticeKey: "zotlit-resource-pack-notices",
  },
  pandoc: {
    id: "zotlit-pandoc",
    name: "ZotLit Pandoc Pack",
    noticeKey: "zotlit-pandoc-pack-notices",
  },
} as const satisfies Record<
  string,
  { readonly id: string; readonly name: string; readonly noticeKey: string }
>;

export type PackName = keyof typeof PACKS;

export const RESOURCE_PACK_ID = PACKS.core.id;

export const PANDOC_PACK_ID = PACKS.pandoc.id;

export const PACK_NOTICE_KEY = PACKS.core.noticeKey;
