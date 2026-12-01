import { buildFilterVariant } from "./variant.ts";
import filterSource from "./zotlit-cite.lua?raw";

export const pandocCliFilter = (): string =>
  buildFilterVariant(filterSource, "cli");
export const pandocSandboxFilter = (): string =>
  buildFilterVariant(filterSource, "sandbox");
export { default as pandocDefaults } from "./zotlit.yaml?raw";

export {
  PANDOC_DEFAULTS_FILENAME,
  PANDOC_FILTER_FILENAME,
  PANDOC_RESOLVE_MAP_FILENAME,
} from "./names.ts";
