import pandocPack from "@zotlit/pandoc-pack/package.json" with { type: "json" };
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import resources from "@zotlit/resources/package.json" with { type: "json" };
import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";

/** The pins of every pack in one map: each entry name belongs to one pack. */
export const acceptedBinaries = () => ({
  ...packPins(resources),
  ...parsePackPins(pandocPack),
});
