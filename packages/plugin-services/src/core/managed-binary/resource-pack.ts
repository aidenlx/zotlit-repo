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

export interface PackRelease {
  readonly repo: string;
  readonly version: string;
  readonly bytes: number;
}

/** The release of the pack that this build works with. */
export function packRelease(pack: PackName): PackRelease {
  return __PACK_RELEASES__[pack];
}
