import { Schema } from "effect";

import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";
import type { SliceSettings } from "@zotlit/plugin-services/core/settings/slice.ts";

export const MCP_PATH = "/mcp";
export const mcpUrl = (port: number) => `http://127.0.0.1:${port}${MCP_PATH}`;

export const mcpPort = Schema.Int.check(
  Schema.isBetween({ minimum: 1024, maximum: 65535 }),
);
export const mcpSettings = settingsSlice(
  {
    "mcp.enabled": Schema.Boolean,
    "mcp.port": mcpPort,
  },
  { "mcp.enabled": false, "mcp.port": 27321 },
);

declare module "@zotlit/plugin-services/core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof mcpSettings> {}
}
