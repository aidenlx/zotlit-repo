// The level abbreviations and the message loop follow dahlia/logtape `packages/logtape/src/formatter.ts` (@logtape/logtape 2.0.7).
// Original implementation © 2024–2025 Hong Minhee, MIT License.

export const LOG_LEVELS = [
  "trace",
  "debug",
  "info",
  "warning",
  "error",
  "fatal",
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LogRecord {
  readonly category: readonly string[];
  readonly level: LogLevel;
  readonly message: readonly unknown[];
  readonly rawMessage: string;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly timestamp: number;
}

const LEVEL_STYLES: Record<LogLevel, string> = {
  trace: "background:#9CA3AF;color:white;padding:1px 4px;border-radius:2px;",
  debug: "background:#5A7FFF;color:white;padding:1px 4px;border-radius:2px;",
  info: "background:#2CC773;color:white;padding:1px 4px;border-radius:2px;",
  warning: "background:#FFA500;color:black;padding:1px 4px;border-radius:2px;",
  error: "background:#DC3545;color:white;padding:1px 4px;border-radius:2px;",
  fatal: "background:#8B0000;color:white;padding:1px 4px;border-radius:2px;",
};

const LEVEL_ABBREVIATIONS: Record<LogLevel, string> = {
  trace: "TRC",
  debug: "DBG",
  info: "INF",
  warning: "WRN",
  error: "ERR",
  fatal: "FTL",
};

let timeFormat: Intl.DateTimeFormat | undefined;

function formatTimestamp(epochMs: number): string {
  timeFormat ??= new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  });
  const parts = timeFormat.formatToParts(epochMs);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("hour")}:${part("minute")}:${part("second")}.${part("fractionalSecond")}`;
}

function escapeFormat(s: string): string {
  return s.replaceAll("%", "%%");
}

export function devToolsFormatter(record: LogRecord): readonly unknown[] {
  const timestamp = formatTimestamp(record.timestamp);
  const levelAbbr = LEVEL_ABBREVIATIONS[record.level] ?? record.level;
  const category = escapeFormat(record.category.join("/"));

  let msg = "";
  const values: unknown[] = [];
  for (let i = 0; i < record.message.length; i++) {
    if (i % 2 === 0) {
      msg += escapeFormat(record.message[i] as string);
    } else {
      msg += "%o";
      values.push(record.message[i]);
    }
  }

  const hasProperties = Object.keys(record.properties).length > 0;

  const formatString = hasProperties
    ? `%c${timestamp}%c %c${levelAbbr}%c %c${category}%c ${msg} %o`
    : `%c${timestamp}%c %c${levelAbbr}%c %c${category}%c ${msg}`;

  const styles = [
    "color:#888;",
    "",
    LEVEL_STYLES[record.level] ?? "",
    "",
    "color:#666;",
    "",
  ];

  if (hasProperties) {
    return [formatString, ...styles, ...values, record.properties];
  }
  return [formatString, ...styles, ...values];
}
