import { Option, Redacted, Result } from "effect";
import { describe, expect, it } from "vitest";

import { PollStep, pollStep } from "./code-poll.ts";
import { TokenRequestFailed } from "./oauth-requests.ts";

const refused = (retryAt: number) => ({
  kind: "limit" as const,
  code: "TOO_MANY_REQUESTS",
  retryAt,
});

describe("the next step of a code poll after its answer", () => {
  const waits = { waitMs: 2000, nextMs: 9000 };
  it.each([
    {
      name: "waits the interval after authorization_pending",
      failure: TokenRequestFailed.make({
        reason: "status",
        status: 400,
        deviceAnswer: "pending",
      }),
      step: PollStep.Wait({ waits: { waitMs: 2000, nextMs: 2000 } }),
    },
    {
      name: "waits until the time of a refusal that answers authorization_pending",
      failure: TokenRequestFailed.make({
        reason: "refused",
        status: 429,
        deviceAnswer: "pending",
        refusal: refused(15_000),
      }),
      step: PollStep.Wait({ waits: { waitMs: 2000, nextMs: 5000 } }),
    },
    {
      name: "adds five seconds to the interval after slow_down",
      failure: TokenRequestFailed.make({
        reason: "status",
        status: 400,
        deviceAnswer: "slow-down",
      }),
      step: PollStep.Wait({ waits: { waitMs: 7000, nextMs: 7000 } }),
    },
    {
      name: "ends as expired after expired_token",
      failure: TokenRequestFailed.make({
        reason: "status",
        status: 400,
        deviceAnswer: "expired",
      }),
      step: PollStep.End({ notice: "codeExpired" }),
    },
    {
      name: "ends as denied after access_denied",
      failure: TokenRequestFailed.make({
        reason: "status",
        status: 400,
        deviceAnswer: "denied",
      }),
      step: PollStep.End({ notice: "denied" }),
    },
    {
      name: "waits until the time of a refusal that is later than the interval",
      failure: TokenRequestFailed.make({
        reason: "refused",
        status: 429,
        refusal: refused(15_000),
      }),
      step: PollStep.Wait({ waits: { waitMs: 2000, nextMs: 5000 } }),
    },
    {
      name: "waits the interval after a refusal whose time is sooner",
      failure: TokenRequestFailed.make({
        reason: "refused",
        status: 503,
        refusal: refused(10_500),
      }),
      step: PollStep.Wait({ waits: { waitMs: 2000, nextMs: 2000 } }),
    },
    {
      name: "ends as failed after an answer that is no refusal and no device answer",
      failure: TokenRequestFailed.make({ reason: "status", status: 404 }),
      step: PollStep.End({ notice: "failed" }),
    },
  ])("$name", ({ failure, step }) => {
    expect(pollStep(waits, Result.fail(failure), 10_000)).toEqual(step);
  });

  it("signs in with the tokens of an allowed code", () => {
    const tokens = {
      accessToken: Redacted.make("AccessMarker"),
      refreshToken: Redacted.make("RefreshMarker"),
      idToken: Option.none(),
      expiresInSeconds: 900,
    };
    expect(pollStep(waits, Result.succeed(tokens), 10_000)).toEqual(
      PollStep.SignIn({ tokens }),
    );
  });
});
