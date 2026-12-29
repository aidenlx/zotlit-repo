import { Option, Redacted, Result } from "effect";
import { describe, expect, it } from "vitest";

import { AuthorizationRefused, CallbackRejected } from "./oauth.ts";
import type { PendingRoute } from "./ports.ts";
import {
  ArrivalDecision,
  arrivalDecision,
  CallbackDecision,
  callbackDecision,
  CheckDecision,
  checkDecision,
} from "./sign-in-attempt.ts";
import { RowState, Via } from "./state.ts";

import { SCRIPTED_CLOUD } from "#__fixtures__/scripted-cloud.ts";

const VAULT = "vault-a";
const route = (vaultId = VAULT): PendingRoute => ({
  state: "attempt-1",
  vaultId,
  expires: 60_000,
});

describe("the decision on a callback before its attempt resumes", () => {
  it.each([
    [
      "withdraws a cancelled attempt, with or without its route",
      { known: "cancelled" as const, route: Option.some(route()) },
      CallbackDecision.Withdrawn(),
    ],
    [
      "fails as used when a callback of the attempt came before",
      { known: "used" as const, route: Option.none() },
      CallbackDecision.Failed({ reason: "used" }),
    ],
    [
      "fails as expired when the attempt ended at its time",
      { known: "expired" as const, route: Option.none() },
      CallbackDecision.Failed({ reason: "expired" }),
    ],
    [
      "fails as unknown with no route and no ended attempt",
      { known: undefined, route: Option.none() },
      CallbackDecision.Failed({ reason: "unknown-state" }),
    ],
    [
      "fails as another vault's when the route names another vault",
      { known: undefined, route: Option.some(route("vault-b")) },
      CallbackDecision.Failed({ reason: "other-vault" }),
    ],
    [
      "resumes the attempt of a route of this vault",
      { known: undefined, route: Option.some(route()) },
      CallbackDecision.Resume({ route: route() }),
    ],
  ])("%s", (_name, input, decision) => {
    expect(callbackDecision({ ...input, vaultId: VAULT })).toEqual(decision);
  });
});

const waiting = (id: string) =>
  RowState.SigningIn({
    attempt: { id, config: SCRIPTED_CLOUD, via: Via.Browser() },
  });

describe("the decision on a callback once its attempt resumed", () => {
  const attempt = {
    id: "attempt-1",
    config: SCRIPTED_CLOUD,
    via: Via.Browser(),
  };
  it.each([
    {
      name: "fails when the vault signs in with another attempt",
      current: waiting("attempt-2"),
      now: 59_999,
      decision: ArrivalDecision.NotWaiting(),
    },
    {
      name: "fails when the vault waits for no attempt",
      current: RowState.SignedOut({ notice: "none" }),
      now: 59_999,
      decision: ArrivalDecision.NotWaiting(),
    },
    {
      name: "ends the attempt at the time its route expires",
      current: waiting("attempt-1"),
      now: 60_000,
      decision: ArrivalDecision.Expired({ attempt }),
    },
    {
      name: "exchanges the code before that time",
      current: waiting("attempt-1"),
      now: 59_999,
      decision: ArrivalDecision.Exchange({ attempt }),
    },
  ])("$name", ({ current, now, decision }) => {
    expect(arrivalDecision(current, route(), now)).toEqual(decision);
  });
});

const CODE = Redacted.make("CodeMarker");

describe("the decision on a callback after its transaction is checked", () => {
  it.each([
    {
      name: "exchanges the code of a callback that passes the checks",
      checked: Result.succeed(CODE),
      decision: CheckDecision.Exchange({ code: CODE }),
    },
    {
      name: "keeps the attempt when the callback names no issuer",
      checked: Result.fail(CallbackRejected.make({ reason: "missingIssuer" })),
      decision: CheckDecision.Issuer(),
    },
    {
      name: "keeps the attempt when the callback names another issuer",
      checked: Result.fail(CallbackRejected.make({ reason: "issuerMismatch" })),
      decision: CheckDecision.Issuer(),
    },
    {
      name: "refuses a callback whose state does not match",
      checked: Result.fail(CallbackRejected.make({ reason: "stateMismatch" })),
      decision: CheckDecision.Refused(),
    },
    {
      name: "refuses a callback that grants no code",
      checked: Result.fail(AuthorizationRefused.make({})),
      decision: CheckDecision.Refused(),
    },
  ])("$name", ({ checked, decision }) => {
    expect(checkDecision(checked)).toEqual(decision);
  });
});
