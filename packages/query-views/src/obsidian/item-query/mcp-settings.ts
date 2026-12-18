import { Schema } from "effect";

import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";
import type { SliceSettings } from "@zotlit/plugin-services/core/settings/slice.ts";

export const mcpPort = Schema.Int.check(
  Schema.isBetween({ minimum: 1024, maximum: 65535 }),
);
export const mcpSettings = settingsSlice(
  {
    "mcp.enabled": Schema.Boolean,
    "mcp.port": mcpPort,
    "mcp.secret-id": Schema.String,
  },
  { "mcp.enabled": false, "mcp.port": 27321, "mcp.secret-id": "" },
);

declare module "@zotlit/plugin-services/core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof mcpSettings> {}
}
