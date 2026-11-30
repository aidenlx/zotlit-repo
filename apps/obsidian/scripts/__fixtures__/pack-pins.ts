import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";

import resources from "../../../resources/package.json" with { type: "json" };

export const PACK_PINS = packPins(resources);

export const SQLITE_ENGINE_PIN = resources.version;
