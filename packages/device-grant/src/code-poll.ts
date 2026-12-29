import type { Redacted } from "effect";
import {
  Clock,
  Data,
  Duration,
  Effect,
  Option,
  Result,
  Schedule,
} from "effect";

import type { DeviceCode, TokenRequestFailed } from "./oauth-requests.ts";
import { tokenFailureLog } from "./oauth-requests.ts";

const SLOW_DOWN_MS = 5 * 1000;
const MAX_BACKOFF_MS = 60 * 1000;

const lostAnswerBackoff = (waitMs: number) =>
  Schedule.exponential(Duration.millis(waitMs * 2)).pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(
        Duration.min(
          duration,
          Duration.millis(Math.max(waitMs, MAX_BACKOFF_MS)),
        ),
      ),
    ),
  );

const isLostPoll = ({
  reason,
  status,
  refusal,
  deviceAnswer,
}: TokenRequestFailed) =>
  reason === "transport" ||
  (status !== undefined &&
    status >= 500 &&
    refusal === undefined &&
    deviceAnswer === undefined);

export interface PollWaits {
  readonly waitMs: number;
  readonly nextMs: number;
}

export type PollStep<T> = Data.TaggedEnum<{
  Wait: { readonly waits: PollWaits };
  End: { readonly notice: "failed" | "denied" | "codeExpired" };
  SignIn: { readonly tokens: T };
}>;
interface PollStepOf extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: PollStep<this["A"]>;
}
export const PollStep = Data.taggedEnum<PollStepOf>();

export const pollStep = <T>(
  { waitMs }: PollWaits,
  answer: Result.Result<T, TokenRequestFailed>,
  answeredAt: number,
): PollStep<T> => {
  if (Result.isSuccess(answer))
    return PollStep.SignIn({ tokens: answer.success });
  const { deviceAnswer, refusal } = answer.failure;
  const nextMs =
    refusal === undefined
      ? waitMs
      : Math.max(waitMs, refusal.retryAt - answeredAt);
  switch (deviceAnswer) {
    case "pending":
      return PollStep.Wait({ waits: { waitMs, nextMs } });
    case "slow-down":
      return PollStep.Wait({
        waits: { waitMs: waitMs + SLOW_DOWN_MS, nextMs: waitMs + SLOW_DOWN_MS },
      });
    case "expired":
      return PollStep.End({ notice: "codeExpired" });
    case "denied":
      return PollStep.End({ notice: "denied" });
    case undefined:
      return refusal === undefined
        ? PollStep.End({ notice: "failed" })
        : PollStep.Wait({ waits: { waitMs, nextMs } });
  }
};

export const pollDeviceToken = Effect.fnUntraced(function* <T>({
  code,
  issuedAt,
  token,
}: {
  readonly code: Pick<
    DeviceCode,
    "deviceCode" | "expiresInSeconds" | "intervalSeconds"
  >;
  readonly issuedAt: number;
  readonly token: (
    deviceCode: Redacted.Redacted,
  ) => Effect.Effect<T, TokenRequestFailed>;
}) {
  const expiresAt = issuedAt + code.expiresInSeconds * 1000;
  const intervalMs = code.intervalSeconds * 1000;
  let waits: PollWaits = { waitMs: intervalMs, nextMs: intervalMs };
  for (;;) {
    const left = expiresAt - (yield* Clock.currentTimeMillis);
    yield* Effect.sleep(
      Duration.millis(Math.max(0, Math.min(waits.nextMs, left))),
    );
    const now = yield* Clock.currentTimeMillis;
    if (now >= expiresAt) return PollStep.End({ notice: "codeExpired" });
    const answered = yield* token(code.deviceCode).pipe(
      Effect.tapError((failure) =>
        isLostPoll(failure)
          ? tokenFailureLog("code-token", failure)
          : Effect.void,
      ),
      Effect.retry({
        while: isLostPoll,
        schedule: lostAnswerBackoff(waits.waitMs),
      }),
      Effect.result,
      Effect.timeoutOption(Duration.millis(expiresAt - now)),
    );
    if (Option.isNone(answered)) return PollStep.End({ notice: "codeExpired" });
    const answer = answered.value;
    const answeredAt = yield* Clock.currentTimeMillis;
    const step = pollStep(waits, answer, answeredAt);
    if (step._tag === "SignIn") return step;
    if (Result.isFailure(answer) && answer.failure.deviceAnswer === undefined)
      yield* tokenFailureLog("code-token", answer.failure);
    if (step._tag === "End") return step;
    waits = step.waits;
  }
});
