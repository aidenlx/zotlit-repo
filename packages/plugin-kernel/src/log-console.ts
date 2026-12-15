import * as Cause from "effect/Cause";
import * as Logger from "effect/Logger";

import { devToolsFormatter } from "@zotlit/shared/log-formatter";
import type { LogLevel, LogRecord } from "@zotlit/shared/log-formatter";

const METHODS = {
  trace: "debug",
  debug: "debug",
  info: "info",
  warning: "warn",
  error: "error",
  fatal: "error",
} as const satisfies Record<LogLevel, keyof Console>;

const TEXT_LIMIT = 2_000;
const RECORD_LIMIT = 16_000;
const DEPTH_LIMIT = 5;
const ENTRY_LIMIT = 20;
const CREDENTIAL = /authorization|cookie|password|secret|token|api.?key/i;
const ERROR_KEYS = new Set(["name", "message", "stack", "cause"]);
const UNREADABLE = "[unreadable]";

type Plain =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly Plain[]
  | { readonly [key: string]: Plain };

/**
 * The console keeps each argument for as long as its history lasts, also with no
 * inspector attached, and an error's captured stack reaches the module that
 * threw it.
 */
function plainCopy(): {
  value: (value: unknown) => Plain;
  fields: (fields: Readonly<Record<string, unknown>>) => Record<string, Plain>;
} {
  let budget = RECORD_LIMIT;
  const text = (value: string): string => {
    const kept = value.slice(0, Math.max(0, Math.min(TEXT_LIMIT, budget)));
    budget -= kept.length;
    return kept.length < value.length ? `${kept}…` : kept;
  };
  const entries = (
    pairs: readonly (readonly [string, unknown])[],
    depth: number,
  ): Record<string, Plain> => {
    const copied: Record<string, Plain> = {};
    for (const [key, item] of pairs.slice(0, ENTRY_LIMIT)) {
      budget -= key.length;
      copied[key] = CREDENTIAL.test(key) ? "[redacted]" : copy(item, depth + 1);
    }
    if (pairs.length > ENTRY_LIMIT)
      copied["…"] = `${pairs.length - ENTRY_LIMIT} more`;
    return copied;
  };
  const ownFields = (value: object) =>
    Object.entries(Object.getOwnPropertyDescriptors(value)).flatMap(
      ([key, field]) =>
        field.enumerable
          ? [[key, "value" in field ? field.value : "[Getter]"] as const]
          : [],
    );
  const errorFields = (error: Error, depth: number): Record<string, Plain> => ({
    name: text(error.name),
    message: text(error.message),
    ...(typeof error.stack === "string" && { stack: text(error.stack) }),
    ...(error.cause !== undefined && { cause: copy(error.cause, depth + 1) }),
    ...entries(
      ownFields(error).filter(([key]) => !ERROR_KEYS.has(key)),
      depth,
    ),
  });
  const copy = (value: unknown, depth: number): Plain => {
    budget -= 1;
    try {
      switch (typeof value) {
        case "string":
          return text(value);
        case "number":
        case "boolean":
        case "undefined":
          return value;
        case "bigint":
          return `${value}n`;
        case "symbol":
          return text(value.toString());
        case "function":
          return `[Function ${value.name || "anonymous"}]`;
        case "object":
          return value === null ? null : copyObject(value, depth);
      }
    } catch {
      return UNREADABLE;
    }
  };
  const copyObject = (value: object, depth: number): Plain => {
    if (budget <= 0 || depth > DEPTH_LIMIT) return "…";
    if (Cause.isCause(value)) {
      const errors = Cause.prettyErrors(value);
      return copy(errors.length === 1 ? errors[0] : errors, depth);
    }
    if (Error.isError(value)) return errorFields(value, depth);
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
      return `[${value.constructor.name} of ${value.byteLength} bytes]`;
    if (Array.isArray(value)) {
      const items = value
        .slice(0, ENTRY_LIMIT)
        .map((item: unknown) => copy(item, depth + 1));
      return value.length > ENTRY_LIMIT
        ? [...items, `… ${value.length - ENTRY_LIMIT} more`]
        : items;
    }
    const { toJSON } = value as { toJSON?: unknown };
    if (
      typeof toJSON === "function" &&
      Object.getPrototypeOf(value) !== Object.prototype
    )
      return copy(toJSON.call(value), depth + 1);
    return entries(ownFields(value), depth);
  };
  return {
    value: (value) => copy(value, 0),
    fields: (fields) => entries(Object.entries(fields), 0),
  };
}

export const consoleLogSink = Logger.make<LogRecord, void>(
  ({ message: record }) => {
    const copy = plainCopy();
    // oxlint-disable-next-line obsidianmd/rule-custom-message -- the console sink of the plugin's logger
    console[METHODS[record.level]](
      ...devToolsFormatter({
        ...record,
        message: record.message.map((part, index) =>
          index % 2 === 0 ? part : copy.value(part),
        ),
        properties: copy.fields(record.properties),
      }),
    );
  },
);
