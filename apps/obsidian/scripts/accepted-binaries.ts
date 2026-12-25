import pandocPack from "@zotlit/pandoc-pack/package.json" with { type: "json" };
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import resources from "@zotlit/resources/package.json" with { type: "json" };
import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";

export function acceptedBinaries(): ReturnType<typeof packPins> {
  const core = packPins(resources);
  const pandoc = parsePackPins(pandocPack);
  const shared = Object.keys(pandoc).filter((name) =>
    Object.hasOwn(core, name),
  );
  if (shared.length > 0)
    throw new Error(
      `Both packs pin ${shared.join(", ")}: give each Pack Entry to one pack`,
    );
  return { ...core, ...pandoc };
}
