import { shellStart } from "@zotlit/plugin-shell/obsidian/plugin.ts";

import { host } from "./host.ts";

export const start = shellStart(host);
