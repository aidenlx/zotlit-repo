import { Context, Effect, Layer } from "effect";

export class ZoteroEnv extends Context.Service<
  ZoteroEnv,
  {
    readonly profileDir: string;
    readonly dataDir: string;
    readonly locale: string;
    /** The name of this computer, which can change while Zotero runs. */
    readonly hostName: Effect.Effect<string | undefined>;
  }
>()("zotlit/zotero/ZoteroEnv") {}

/** Zotero changes no directory and no locale before a restart. */
export const layerZoteroEnv = Layer.sync(ZoteroEnv, () => ({
  profileDir: Zotero.Profile.dir,
  dataDir: Zotero.DataDirectory.dir,
  locale: Zotero.locale,
  hostName: Effect.try({
    try: () => Services.dns.myHostName || undefined,
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined)),
}));
