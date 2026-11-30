import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";

import resources from "../../resources/package.json" with { type: "json" };

export const acceptedBinaries = () => packPins(resources);
