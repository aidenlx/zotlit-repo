import { Schema } from "effect";

import { LOG_LEVELS } from "@zotlit/shared/log-formatter";

import { settingsSlice } from "#core/settings/slice.ts";

const logLevel = Schema.NullOr(Schema.Literals(LOG_LEVELS));
export type LogLevel = typeof logLevel.Type;

export { LOG_LEVELS };

export const isLogLevel = (value: string): value is NonNullable<LogLevel> =>
  LOG_LEVELS.some((level) => level === value);

export const logSettings = settingsSlice(
  {
    "log.level": logLevel,
    "log.to-file": Schema.Boolean,
  },
  {
    "log.level": __DEV__ ? "trace" : "info",
    "log.to-file": false,
  },
);
