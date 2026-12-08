import type { Cause, LogLevel } from "effect";
import { Effect } from "effect";

type ExactFields<Shape, F extends Shape> = F &
  Record<Exclude<keyof F, keyof Shape>, never>;

export function selectFields<F extends object>(
  fields: F,
  keys: readonly (keyof F)[],
): Partial<F> {
  const selected: Partial<F> = {};
  for (const key of keys) {
    const value = fields[key];
    if (typeof value === "string" || typeof value === "number")
      selected[key] = value;
  }
  return selected;
}

export function makeEventLogger<
  Event extends string,
  Fields extends { outcome?: string | undefined },
>(project: (fields: Fields) => Partial<Fields>) {
  return {
    withStep: <F extends Fields>(fields: ExactFields<Fields, F>) =>
      Effect.annotateLogs(project(fields)),
    annotateStep: <F extends Fields>(fields: ExactFields<Fields, F>) =>
      Effect.annotateLogsScoped(project(fields)),
    logEvent: <F extends Fields & { outcome: string }>(
      event: Event,
      fields: ExactFields<Fields, F>,
      options:
        | LogLevel.Severity
        | {
            level: LogLevel.Severity;
            cause: Cause.Cause<unknown> | undefined;
          } = "Info",
    ) => {
      const { level, cause } =
        typeof options === "string"
          ? { level: options, cause: undefined }
          : options;
      return Effect.annotateLogs(Effect.logWithLevel(level)(cause), {
        ...project(fields),
        event,
      });
    },
  };
}

export const apiEvents = ["api.authorized", "api.refused"] as const;
const apiFields = ["outcome", "reason", "accountId", "requestId"] as const;
type ApiFields = Partial<Record<(typeof apiFields)[number], string>>;
export const { logEvent, withStep } = makeEventLogger<
  (typeof apiEvents)[number],
  ApiFields
>((fields) => selectFields(fields, apiFields));
