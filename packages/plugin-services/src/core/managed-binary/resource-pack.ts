export const PACKS = {
  core: {
    id: "zotlit-resources",
    name: "ZotLit Resource Pack",
  },
  reader: {
    id: "zotlit-reader-pack",
    name: "ZotLit Reader Pack",
  },
  pandoc: {
    id: "zotlit-pandoc",
    name: "ZotLit Pandoc Pack",
    noticeKey: "zotlit-pandoc-pack-notices",
  },
} as const satisfies Record<
  string,
  { readonly id: string; readonly name: string; readonly noticeKey?: string }
>;

export type PackName = keyof typeof PACKS;

/** The pack without which a plugin starts no feature: `core` for ZotLit, `reader` for ZotLit Reader. */
export type RequiredPackName = Exclude<PackName, "pandoc">;

export const RESOURCE_PACK_ID = PACKS.core.id;

export const PANDOC_PACK_ID = PACKS.pandoc.id;

export interface PackRelease {
  readonly repo: string;
  readonly version: string;
  readonly bytes: number;
}

export function packRelease(pack: PackName): PackRelease {
  return __PACK_RELEASES__[pack];
}
