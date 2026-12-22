import type { Scope } from "effect";
import { Cause, Console, DateTime, Effect, Logger, Schema } from "effect";
import type { DataAdapter } from "obsidian";

import type { LogRecord } from "@zotlit/plugin-kernel/effect-log.ts";

export class LogFileError extends Schema.TaggedError<
  LogFileError,
  { readonly brand: unique symbol }
>()("LogFileError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const logFileError = (cause: unknown) =>
  LogFileError.make({
    message: Error.isError(cause) ? cause.message : String(cause),
    cause,
  });

const errorFields = (_key: string, value: unknown): unknown => {
  if (!(value instanceof Error)) return value;
  const fields: Record<string, unknown> = {
    name: value.name,
    message: value.message,
  };
  if (typeof value.stack === "string") fields["stack"] = value.stack;
  if (value.cause !== undefined) fields["cause"] = value.cause;
  if (value instanceof AggregateError) fields["errors"] = value.errors;
  for (const key of Object.keys(value))
    if (!(key in fields)) fields[key] = (value as never)[key];
  return fields;
};

const messageText = (message: readonly unknown[]): unknown => {
  if (message.length === 1) return message[0];
  let text = "";
  for (let i = 0; i < message.length; i++)
    text += i % 2 === 0 ? String(message[i]) : JSON.stringify(message[i]);
  return text;
};

const lineOf = (record: LogRecord): string =>
  `${JSON.stringify(
    {
      "@timestamp": DateTime.formatIso(DateTime.makeUnsafe(record.timestamp)),
      level: record.level === "warning" ? "WARN" : record.level.toUpperCase(),
      message: messageText(record.message),
      logger: record.category.join("."),
      properties: record.properties,
    },
    errorFields,
  )}\n`;

const readable = (value: unknown): unknown => {
  try {
    JSON.stringify(value, errorFields);
    return value;
  } catch {
    return "[unreadable]";
  }
};

export const jsonLine = (record: LogRecord): string => {
  try {
    return lineOf(record);
  } catch {
    return lineOf({
      ...record,
      message: record.message.map((part, index) =>
        index % 2 === 0 ? part : readable(part),
      ),
      properties: Object.fromEntries(
        Object.entries(record.properties).map(([key, value]) => [
          key,
          readable(value),
        ]),
      ),
    });
  }
};

export const LOG_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const LOG_FILE_KEPT_BYTES = 1024 * 1024;

export type LogFileAdapter = Pick<
  DataAdapter,
  "stat" | "read" | "write" | "append"
>;

const byteLength = (text: string) => new TextEncoder().encode(text).length;

const newestLines = (text: string, bytes: number): string => {
  const encoded = new TextEncoder().encode(text);
  if (encoded.length <= bytes) return text;
  const tail = encoded.subarray(encoded.length - bytes);
  const lineEnd = tail.indexOf(0x0a);
  return lineEnd === -1
    ? ""
    : new TextDecoder().decode(tail.subarray(lineEnd + 1));
};

const tryFile = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: logFileError });

export const clearLogFile = (
  adapter: Pick<LogFileAdapter, "write">,
  path: string,
): Effect.Effect<void, LogFileError> => tryFile(() => adapter.write(path, ""));

export const openVaultFileSink = (
  adapter: LogFileAdapter,
  path: string,
): Effect.Effect<Logger.Logger<LogRecord, void>, LogFileError, Scope.Scope> =>
  Effect.gen(function* () {
    const stat = yield* tryFile(() => adapter.stat(path));
    if (stat === null) yield* tryFile(() => adapter.write(path, ""));
    let size = stat?.size ?? 0;
    const keepNewest = tryFile(async () => {
      const text = await adapter.read(path);
      size = byteLength(text);
      if (size <= LOG_FILE_MAX_BYTES) return;
      const kept = newestLines(text, LOG_FILE_KEPT_BYTES);
      await adapter.write(path, kept);
      size = byteLength(kept);
    });
    return yield* Logger.batched(
      Logger.make<LogRecord, string>(({ message }) => jsonLine(message)),
      {
        window: "1 second",
        flush: (lines) =>
          Effect.gen(function* () {
            const text = lines.join("");
            yield* tryFile(() => adapter.append(path, text));
            size += byteLength(text);
            if (size > LOG_FILE_MAX_BYTES) yield* keepNewest;
          }).pipe(
            Effect.catchCause((cause) =>
              Console.error(
                "Failed to write to plugin log file",
                Cause.squash(cause),
              ),
            ),
          ),
      },
    );
  });
