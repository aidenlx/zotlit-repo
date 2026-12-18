import type { Redacted } from "effect";
import { Clock, Effect, MutableHashMap, Option } from "effect";

import { retryAt } from "@zotlit/shared/retry-delay";
import type { RequestPause } from "@zotlit/web-library";

export function makeKeyPauses() {
  const deadlines = MutableHashMap.empty<
    readonly [string, Redacted.Redacted<string>],
    number
  >();
  const deadlineOf = (entry: readonly [string, Redacted.Redacted<string>]) =>
    Option.getOrElse(MutableHashMap.get(deadlines, entry), () => 0);
  const of = (
    baseUrl: string,
    apiKey: Redacted.Redacted<string>,
  ): RequestPause => {
    const entry = [baseUrl, apiKey] as const;
    return {
      until: Effect.map(Clock.currentTimeMillis, (now) => {
        const until = deadlineOf(entry);
        if (until > now) return until;
        MutableHashMap.remove(deadlines, entry);
        return 0;
      }),
      extend: (delay) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          const next = Math.max(deadlineOf(entry), retryAt(now, delay));
          MutableHashMap.set(deadlines, entry, next);
          return next;
        }),
    };
  };
  return { of, size: () => MutableHashMap.size(deadlines) };
}
