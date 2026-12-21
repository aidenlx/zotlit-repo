import resources from "@zotlit/resources/package.json" with { type: "json" };
import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";

export const acceptedBinaries = () => packPins(resources);
