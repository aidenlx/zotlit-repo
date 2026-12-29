import {
  Effect,
  Equivalence,
  Option,
  Redacted,
  Result,
  Semaphore,
} from "effect";

import type { CloudConfig } from "@zotlit/device-grant/cloud.ts";
import type { TokenRequestFailed } from "@zotlit/device-grant/oauth-requests.ts";
import { tokenFailureLog } from "@zotlit/device-grant/oauth-requests.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { run } from "@zotlit/shared/machine";

import type { OAuthClient } from "./oauth.ts";
import { RevocationStore } from "./ports.ts";
import type { Revocation } from "./session-record.ts";
import { revocationsOf, revocationsText } from "./session-record.ts";
import { queuesToken, SignOutEvent, SignOutMachine } from "./sign-out.ts";
import type { Mark } from "./tokens.ts";

type RevocationOutcome = "confirmed" | "refused" | "answered" | "unanswered";

function revocationOutcome({ status }: TokenRequestFailed): RevocationOutcome {
  if (status === undefined) return "unanswered";
  if (status === 400) return "confirmed";
  return status >= 400 && status < 500 && status !== 408 && status !== 429
    ? "refused"
    : "answered";
}

const isFinal = (outcome: RevocationOutcome | undefined) =>
  outcome === "confirmed" || outcome === "refused";

const sameToken = Redacted.makeEquivalence(Equivalence.strictEqual<string>());

const sameEntry = (a: Revocation, b: Revocation) =>
  a.issuer === b.issuer && sameToken(a.refreshToken, b.refreshToken);

interface RevocationQueueOptions {
  readonly clientFor: (config: CloudConfig) => OAuthClient;
}

export const makeRevocationQueue = Effect.fnUntraced(function* ({
  clientFor,
}: RevocationQueueOptions) {
  const revocations = yield* RevocationStore;
  const signingOut = yield* run(SignOutMachine);
  const queueLock = yield* Semaphore.make(1);
  const settleLock = yield* Semaphore.make(1);

  const waitingRevocations = Effect.map(revocations.read, (text) =>
    Option.match(text, { onNone: () => [], onSome: revocationsOf }),
  );

  const keepRevocations = (list: readonly Revocation[]) =>
    list.length === 0
      ? revocations.clear
      : Effect.flatMap(revocationsText(list), (text) =>
          revocations.write(text),
        );

  const revokeAt = Effect.fnUntraced(function* (
    config: CloudConfig,
    refreshToken: Redacted.Redacted,
  ) {
    const answer = yield* Effect.result(
      clientFor(config).revoke(refreshToken, {
        tokenTypeHint: "refresh_token",
      }),
    );
    if (Result.isSuccess(answer)) return "confirmed" as const;
    yield* tokenFailureLog("revoke", answer.failure);
    return revocationOutcome(answer.failure);
  });

  const settle = (config: CloudConfig) =>
    Semaphore.withPermit(settleLock)(
      Effect.gen(function* () {
        const sent = yield* Semaphore.withPermit(queueLock)(
          Effect.map(waitingRevocations, (list) =>
            list.filter(({ issuer }) => issuer === config.issuer),
          ),
        );
        const outcomes = yield* Effect.forEach(
          sent,
          (entry) => revokeAt(config, entry.refreshToken),
          { concurrency: 1 },
        );
        const settled = sent.filter((_, index) => isFinal(outcomes[index]));
        yield* Semaphore.withPermit(queueLock)(
          Effect.gen(function* () {
            const list = yield* waitingRevocations;
            const left = list.filter(
              (entry) => !settled.some((done) => sameEntry(done, entry)),
            );
            yield* keepRevocations(left);
            if (!left.some(({ issuer }) => issuer === config.issuer))
              yield* Effect.option(
                signingOut.send(SignOutEvent.RevocationSettled()),
              );
          }),
        );
      }),
    );

  const queue = (mark: Mark, record: Option.Option<Revocation>) =>
    Semaphore.withPermit(queueLock)(
      Effect.gen(function* () {
        if (queuesToken(mark) && Option.isSome(record)) {
          const list = yield* waitingRevocations;
          yield* keepRevocations([
            ...list,
            {
              refreshToken: record.value.refreshToken,
              issuer: record.value.issuer,
            },
          ]);
        }
        const vault = yield* Effect.option(
          signingOut.send(SignOutEvent.SignOutRequested({ mark })),
        );
        return Option.exists(vault, ({ _tag }) => _tag === "Queued");
      }),
    );

  const restore = Effect.fnUntraced(function* (config: CloudConfig) {
    const waiting = yield* waitingRevocations;
    if (waiting.some(({ issuer }) => issuer === config.issuer)) {
      yield* Effect.option(signingOut.send(SignOutEvent.RevocationsRestored()));
      yield* Effect.forkScoped(settle(config).pipe(withLogCategory("account")));
    }
  });

  return {
    state: signingOut.state,
    changes: signingOut.changes,
    queue,
    settle,
    restore,
  };
});
