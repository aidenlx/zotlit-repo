import { Context, Layer } from "effect";

export class ZoteroEnv extends Context.Service<
  ZoteroEnv,
  {
    readonly profileDir: string;
    readonly dataDir: string;
    readonly locale: string;
  }
>()("zotlit/zotero/ZoteroEnv") {}

/** Zotero changes none of these before a restart. */
export const layerZoteroEnv = Layer.sync(ZoteroEnv, () => ({
  profileDir: Zotero.Profile.dir,
  dataDir: Zotero.DataDirectory.dir,
  locale: Zotero.locale,
}));
