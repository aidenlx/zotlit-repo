import { defineHost } from "@zotlit/plugin-shell/obsidian/compose.ts";

import { mobileHost } from "./host.ts";

export const checkedMobileHost = defineHost(mobileHost);
