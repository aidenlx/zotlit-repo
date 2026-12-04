import type { SliceSettings } from "#core/settings/slice.ts";
import { Schema } from "effect";

import { settingsSlice } from "#core/settings/slice.ts";

const serverPort = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(65535),
);

export const serverSettings = settingsSlice(
  {
    "server.enabled": Schema.Boolean,
    "server.live-update": Schema.Boolean,
    "server.port": serverPort,
    "server.hostname": Schema.String,
  },
  {
    "server.enabled": false,
    "server.live-update": true,
    "server.port": 9091,
    "server.hostname": "127.0.0.1",
  },
);

declare module "#core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof serverSettings> {}
}
