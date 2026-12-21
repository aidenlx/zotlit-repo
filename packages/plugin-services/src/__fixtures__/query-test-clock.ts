import { FAILURE_COOLDOWN_MILLIS } from "#core/query-client/service.ts";

export interface TestClock {
  readonly now: () => Temporal.Instant;
  passCooldown: () => void;
}

export function testClock(): TestClock {
  let current = Temporal.Instant.from("2026-11-01T00:00:00Z");
  return {
    now: () => current,
    passCooldown: () => {
      current = current.add({ milliseconds: FAILURE_COOLDOWN_MILLIS + 1 });
    },
  };
}
