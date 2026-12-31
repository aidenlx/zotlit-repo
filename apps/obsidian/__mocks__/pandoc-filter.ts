import { CLI_FILTER } from "@zotlit/citations/core/pandoc/filter/__fixtures__/filter.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

export default { kind: "inline", text: CLI_FILTER } satisfies PackScript;
