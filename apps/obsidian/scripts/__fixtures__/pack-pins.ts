import { parsePackPins } from "@zotlit/resource-pack/pins.ts";

import resources from "../../../resources/package.json" with { type: "json" };

export const PACK_PINS = parsePackPins(resources);

export const SQLITE_ENGINE_PIN = PACK_PINS["sqlite-engine"]!.version;
