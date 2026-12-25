import resources from "../../../resources/package.json" with { type: "json" };
import { acceptedBinaries } from "../accepted-binaries.ts";

export const PACK_PINS = acceptedBinaries();

export const SQLITE_ENGINE_PIN = resources.version;
