import type { CallbackFailure, SignedOutNotice } from "#core/state.ts";
import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import type { AccountPage } from "@zotlit/device-grant/cloud.ts";

import {
  attemptEndNotice,
  callbackNotice,
  closesDialog,
  entryAction,
  revealsAccountRow,
  signInView,
  startEndNotice,
} from "./sign-in-model.ts";

import {
  AccountRead,
  AccountState,
  CallbackOutcome,
  Via,
  Warning,
} from "#core/state.ts";

const ADA: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: DateTime.toDateUtc(DateTime.makeUnsafe("2099-06-15T12:00:00Z")),
  storage: { used_bytes: 0, quota_bytes: 25_000_000_000 },
};
const CONFIG = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};
const CODE = {
  userCode: "WDJBMJHT",
  verificationUri: "https://account.test/device" as AccountPage,
  verificationUriComplete:
    "https://account.test/device?user_code=WDJBMJHT" as AccountPage,
};

const RETRY_AT = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-07T09:30:00Z"),
);

const attemptVia = (via: Via) =>
  AccountState.SigningIn({ attempt: { id: "state-1", config: CONFIG, via } });
const browserAttempt = attemptVia(Via.Browser());
const gettingCode = attemptVia(Via.Getting());
const codeAttempt = attemptVia(Via.Shown({ code: CODE }));
const refusedCode = (wait: "running" | "ended") =>
  attemptVia(Via.Refused({ kind: "limit", retryAt: RETRY_AT, wait }));
const signedOut = (notice: SignedOutNotice) =>
  AccountState.SignedOut({ notice, revocationPending: false });
const signedIn = (account: AccountRead) => AccountState.SignedIn({ account });
const loading = signedIn(AccountRead.Loading({ last: Option.none() }));

describe("the view of the Sign-in dialog", () => {
  it("shows the code in two groups of four, its address and the link with the code", () => {
    expect(signInView(codeAttempt)).toEqual({
      kind: "code",
      code: "WDJB-MJHT",
      address: "https://account.test/device",
      link: "https://account.test/device?user_code=WDJBMJHT",
    });
  });

  it("keeps Try again off after a refused code until its time passes", () => {
    const tryAgainOf = (wait: "running" | "ended") => {
      const view = signInView(refusedCode(wait));
      return view.kind === "refused" ? view.tryAgain : view.kind;
    };
    expect([tryAgainOf("running"), tryAgainOf("ended")]).toEqual(["off", "on"]);
  });
});

describe("the close of the Sign-in dialog", () => {
  it.each<[string, AccountState, AccountState, boolean]>([
    ["closes when the sign-in succeeds", codeAttempt, loading, true],
    [
      "closes when the code request gets no answer",
      gettingCode,
      signedOut("codeAnswerLost"),
      true,
    ],
    [
      "stays open after a failed code request",
      gettingCode,
      signedOut("failed"),
      false,
    ],
    [
      "stays open after a Cancel of a browser sign-in",
      browserAttempt,
      signedOut("cancelled"),
      false,
    ],
  ])("%s", (...[, before, after, closes]) => {
    expect(closesDialog(before, after)).toBe(closes);
  });
});

describe("a press on an account entry", () => {
  it("starts a sign-in until the vault is signed in, then reveals the account row", () => {
    expect([entryAction(browserAttempt), entryAction(loading)]).toEqual([
      "sign-in",
      "reveal-account-row",
    ]);
  });
});

describe("the account row after a sign-in", () => {
  it.each<
    [
      string,
      AccountState,
      AccountState,
      { startedInSettings: boolean; desktop: boolean },
      boolean,
    ]
  >([
    [
      "is revealed when the sign-in that the settings started ends signed in",
      codeAttempt,
      loading,
      { startedInSettings: true, desktop: true },
      true,
    ],
    [
      "is not revealed on Mobile",
      browserAttempt,
      loading,
      { startedInSettings: true, desktop: false },
      false,
    ],
    [
      "is not revealed when the sign-in started in the Library View or the command",
      browserAttempt,
      loading,
      { startedInSettings: false, desktop: true },
      false,
    ],
    [
      "is not revealed after a failed sign-in",
      browserAttempt,
      signedOut("failed"),
      { startedInSettings: true, desktop: true },
      false,
    ],
    [
      "is not revealed after a read of the account",
      loading,
      signedIn(AccountRead.Read({ me: ADA, warning: Warning.None() })),
      { startedInSettings: true, desktop: true },
      false,
    ],
  ])("%s", (...[, before, after, where, revealed]) => {
    expect(revealsAccountRow(before, after, where)).toBe(revealed);
  });
});

describe("whether a sign-in shows a notice at its end", () => {
  const failedEnd = signedOut("failed");

  it.each<[string, AccountState, AccountState, boolean]>([
    ["at a start that fails", signedOut("none"), signedOut("failed"), true],
    [
      "not at a start that leaves the state as it was",
      failedEnd,
      failedEnd,
      false,
    ],
    [
      "not at a start that waits for the browser",
      signedOut("none"),
      browserAttempt,
      false,
    ],
  ])("%s", (...[, before, after, shows]) => {
    expect(startEndNotice(before, after) !== undefined).toBe(shows);
  });

  it.each<[string, AccountState, AccountState, boolean]>([
    ["after an allowed code", codeAttempt, loading, true],
    ["after an expired code", codeAttempt, signedOut("codeExpired"), true],
    [
      "not after a Cancel of the code, which closes the dialog",
      codeAttempt,
      signedOut("cancelled"),
      false,
    ],
    [
      "not after a Cancel while it gets a code",
      gettingCode,
      signedOut("cancelled"),
      false,
    ],
    [
      "after a Cancel of a browser sign-in",
      browserAttempt,
      signedOut("cancelled"),
      true,
    ],
    [
      "not at the end of a browser sign-in, whose callback shows its own notice",
      browserAttempt,
      loading,
      false,
    ],
    [
      "not at a failed end of a browser sign-in, whose callback shows its own notice",
      browserAttempt,
      signedOut("failed"),
      false,
    ],
  ])("%s", (...[, before, after, shows]) => {
    expect(attemptEndNotice(before, after) !== undefined).toBe(shows);
  });
});

const failedWith = (reason: CallbackFailure) =>
  CallbackOutcome.Failed({ reason });

describe("whether a callback shows a notice", () => {
  it.each<CallbackFailure>([
    "refused",
    "exchange",
    "issuer",
    "expired",
    "used",
  ])("for a %s failure while signed out", (reason) => {
    expect(
      callbackNotice(failedWith(reason), signedOut("none")) !== undefined,
    ).toBe(true);
  });

  it.each<[string, CallbackOutcome, AccountState, boolean]>([
    ["after the exchange", CallbackOutcome.SignedIn(), loading, true],
    [
      "not after the exchange when the vault is signed out again",
      CallbackOutcome.SignedIn(),
      AccountState.SignedOut({
        notice: "none",
        end: "endedByServer",
        revocationPending: false,
      }),
      false,
    ],
    [
      "for a sign-in cancelled in Obsidian, also while signed in",
      CallbackOutcome.Withdrawn(),
      loading,
      true,
    ],
    [
      "not in the vault that did not start the sign-in",
      failedWith("other-vault"),
      signedOut("none"),
      false,
    ],
    [
      "for an unknown link while signed out",
      failedWith("unknown-state"),
      signedOut("none"),
      true,
    ],
    [
      "not for an unknown link while signed in",
      failedWith("unknown-state"),
      loading,
      false,
    ],
    ["for a used link while signed in", failedWith("used"), loading, true],
  ])("%s", (...[, outcome, state, shows]) => {
    expect(callbackNotice(outcome, state) !== undefined).toBe(shows);
  });
});
