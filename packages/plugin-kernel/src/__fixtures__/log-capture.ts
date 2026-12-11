import { Effect, Logger, Queue } from "effect";
import type { Cause } from "effect";

import type { LogLevel, LogRecord } from "@zotlit/shared/log-formatter";

import { currentLogOutputs, setLogOutputs } from "#effect-log.ts";

export interface CapturedLogRecord extends LogRecord {
  /** Every argument of the log call but the Cause, joined with a space. `rawMessage` holds only the first. */
  readonly text: string;
  /** The Cause as the code logged it. `properties.error` holds only its squashed error. */
  readonly cause: Cause.Cause<unknown>;
}

export interface CapturedLogs extends Disposable {
  readonly records: CapturedLogRecord[];
  readonly release: () => void;
}

function textOf({ rawMessage, properties }: LogRecord): string {
  const details: unknown = properties["details"];
  return [rawMessage]
    .concat(Array.isArray(details) ? details.map(String) : [])
    .join(" ");
}

export function forwardLogRecords(
  forward: (record: CapturedLogRecord) => void,
  level: LogLevel = "trace",
): Disposable {
  const previous = currentLogOutputs();
  setLogOutputs({
    level,
    sinks: [
      Logger.make<LogRecord, void>(({ message, cause }) =>
        forward({ ...message, text: textOf(message), cause }),
      ),
    ],
  });
  return { [Symbol.dispose]: () => setLogOutputs(previous) };
}

export function captureLogRecords(level: LogLevel = "trace"): CapturedLogs {
  const records: CapturedLogRecord[] = [];
  const forwarding = forwardLogRecords((record) => records.push(record), level);
  const release = () => forwarding[Symbol.dispose]();
  return { records, release, [Symbol.dispose]: release };
}

export const capturedLogQueue = Effect.acquireRelease(
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<LogRecord>();
    const previous = currentLogOutputs();
    setLogOutputs({
      level: "trace",
      sinks: [
        Logger.make<LogRecord, void>(({ message }) => {
          Queue.offerUnsafe(queue, message);
        }),
      ],
    });
    return { queue, previous };
  }),
  ({ previous }) => Effect.sync(() => setLogOutputs(previous)),
).pipe(Effect.map(({ queue }) => queue));
