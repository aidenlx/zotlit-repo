import { parsePackPins } from "@zotlit/resource-pack/pins.ts";

import resources from "../../resources/package.json" with { type: "json" };

export const ACCEPTED_BINARIES = parsePackPins(resources);
