import { shellStart } from "@zotlit/plugin-shell/obsidian/plugin.ts";

import { mobileHost } from "./host.ts";

import { mobileLinkActions } from "#obsidian/link-actions.ts";

export const start = shellStart(mobileHost, { linkActions: mobileLinkActions });
