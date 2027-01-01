import { buildFilterVariant } from "@zotlit/pandoc-pack/worker/filter/variant.ts";
import source from "@zotlit/pandoc-pack/worker/filter/zotlit-cite.lua?raw";

export const CLI_FILTER = buildFilterVariant(source, "cli");
export const SANDBOX_FILTER = buildFilterVariant(source, "sandbox");
