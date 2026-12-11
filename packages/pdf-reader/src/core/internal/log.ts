import type { ReaderLogRecord } from "#/core/host.ts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as References from "effect/References";

import { readerServices } from "#/core/internal/scheduler.ts";

interface LogOwner {
  log?(record: ReaderLogRecord): void;
}

const LEVELS: Partial<Record<string, ReaderLogRecord["level"]>> = {
  Trace: "debug",
  Debug: "debug",
  Info: "info",
  Warn: "warn",
  Error: "error",
  Fatal: "error",
};

export const logTo =
  (owner: LogOwner, area: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    effect.pipe(
      Effect.provideService(
        Logger.CurrentLoggers,
        new Set([
          Logger.make(({ message, logLevel, fiber, date }) => {
            const level = LEVELS[logLevel];
            const [text] = Arr.isArray(message) ? message : [message];
            if (!level || typeof text !== "string") return;
            const fields: Record<string, unknown> = {
              ...fiber.getRef(References.CurrentLogAnnotations),
            };
            const spans = fiber.getRef(References.CurrentLogSpans);
            if (spans.length > 0)
              fields["spans"] = Object.fromEntries(
                spans.map(([label, start]) => [label, date.getTime() - start]),
              );
            owner.log?.({ level, area, message: text, fields });
          }),
        ]),
      ),
      Effect.provideService(References.MinimumLogLevel, "All"),
    );

export function logNow(
  owner: LogOwner,
  area: string,
  record: Effect.Effect<void>,
): void {
  Effect.runSyncWith(readerServices)(record.pipe(logTo(owner, area)));
}
