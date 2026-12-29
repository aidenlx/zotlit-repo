import { Cause, Effect, Layer, Logger, References } from "effect";

import { LogCategory } from "@zotlit/shared/logging";

import { logToBrowserConsole } from "./zotero-log.js";

import { MAIN_BUNDLE_NAME } from "#constant.ts";

export type LogLevel =
  | "trace"
  | "debug"
  | "info"
  | "warning"
  | "error"
  | "fatal";

export interface LogRecord {
  readonly level: LogLevel;
  readonly category: readonly string[];
  readonly rawMessage: string;
  readonly message: readonly unknown[];
  readonly properties: Readonly<Record<string, unknown>>;
  readonly timestamp: number;
}

type Category = readonly ["zotlit", "zotero", ...string[]];

const SOURCE_NAME = `zotlit-${MAIN_BUNDLE_NAME}`;

const RANKS: Record<LogLevel, number> = {
  trace: 6,
  debug: 5,
  info: 4,
  warning: 3,
  error: 2,
  fatal: 1,
};

const ZOTERO_DEBUG_LEVELS: Record<LogLevel, number> = {
  trace: 5,
  debug: 4,
  info: 3,
  warning: 2,
  error: 1,
  fatal: 1,
};

const ABBREVIATIONS: Record<LogLevel, string> = {
  trace: "TRC",
  debug: "DBG",
  info: "INF",
  warning: "WRN",
  error: "ERR",
  fatal: "FTL",
};

export const isLogLevel = (value: unknown): value is LogLevel =>
  typeof value === "string" && Object.hasOwn(RANKS, value);

function errorReplacer(_key: string, value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  const out: Record<string, unknown> = {
    name: value.name,
    message: value.message,
    stack: value.stack,
  };
  if (value.cause !== undefined) out.cause = value.cause;
  return out;
}

function messageParts(
  template: string,
  properties: Readonly<Record<string, unknown>>,
): unknown[] {
  const parts: unknown[] = [];
  let text = "";
  let last = 0;
  for (const match of template.matchAll(/\{\{|\}\}|\{[^{}]*\}/g)) {
    text += template.slice(last, match.index);
    last = match.index + match[0].length;
    if (match[0] === "{{" || match[0] === "}}") text += match[0][0];
    else {
      parts.push(text, properties[match[0].slice(1, -1).trim()]);
      text = "";
    }
  }
  parts.push(text + template.slice(last));
  return parts;
}

function formatRecord(record: LogRecord): string {
  const time = new Date(record.timestamp).toISOString().slice(11, 23);
  const message = record.message
    .map((part, index) => (index % 2 === 0 ? part : JSON.stringify(part)))
    .join("");
  const head = `${time} [${ABBREVIATIONS[record.level]}] ${record.category.join("·")}: ${message}`;
  if (Object.keys(record.properties).length === 0) return head;
  return `${head} ${JSON.stringify(record.properties, errorReplacer)}`;
}

let consoleLevel: LogLevel = "warning";

export function setConsoleLevel(level: LogLevel): void {
  consoleLevel = level;
}

function writeToZotero(record: LogRecord): void {
  const text = formatRecord(record);
  Zotero.debug(text, ZOTERO_DEBUG_LEVELS[record.level]);
  if (RANKS[record.level] > RANKS[consoleLevel]) return;
  const type =
    record.level === "error" || record.level === "fatal"
      ? "error"
      : record.level === "warning"
        ? "warning"
        : "info";
  logToBrowserConsole(text, type, SOURCE_NAME);
}

let sink: (record: LogRecord) => void = () => {};

function writeLog(entry: Omit<LogRecord, "message">): void {
  if (entry.level === "trace") return;
  sink({ ...entry, message: messageParts(entry.rawMessage, entry.properties) });
}

export function replaceLogSink(next: (record: LogRecord) => void): Disposable {
  const previous = sink;
  sink = next;
  return {
    [Symbol.dispose]() {
      sink = previous;
    },
  };
}

type Log = (
  message: string,
  properties?: Readonly<Record<string, unknown>>,
) => void;

export function getLogger(category: Category) {
  const at =
    (level: LogLevel): Log =>
    (message, properties = {}) => {
      writeLog({
        level,
        category,
        rawMessage: message,
        properties,
        timestamp: Date.now(),
      });
    };
  return {
    trace: at("trace"),
    debug: at("debug"),
    info: at("info"),
    warn: at("warning"),
    error: at("error"),
  };
}

const LEVELS = {
  Trace: "trace",
  Debug: "debug",
  Info: "info",
  Warn: "warning",
  Error: "error",
  Fatal: "fatal",
} as const;

const zoteroLogger = Logger.make<unknown, void>(
  ({ message, logLevel, cause, fiber, date }) => {
    if (logLevel === "All" || logLevel === "None") return;
    const parts: readonly unknown[] = Array.isArray(message)
      ? message
      : [message];
    const [text, ...details] = parts;
    const properties: Record<string, unknown> = {
      ...fiber.getRef(References.CurrentLogAnnotations),
    };
    if (details.length > 0) properties.details = details;
    if (cause.reasons.length > 0) properties.error = Cause.squash(cause);
    writeLog({
      level: LEVELS[logLevel],
      category: ["zotlit", "zotero", ...fiber.getRef(LogCategory)],
      rawMessage: String(text),
      properties,
      timestamp: date.getTime(),
    });
  },
);

export const layerZoteroLog = Layer.mergeAll(
  Logger.layer([zoteroLogger]),
  Layer.succeed(References.MinimumLogLevel, "Debug"),
  Layer.effectDiscard(
    Effect.sync(() => {
      sink = writeToZotero;
    }),
  ),
);
