import { Option } from "effect";
import { describe, expect, it } from "vitest";

import type { Me } from "@zotlit/cloud-contract";

import type { AccountEvent as Event } from "./state.ts";
import {
  AccountEvent,
  AccountRead,
  AccountState,
  transition,
} from "./state.ts";

const CONFIG = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};
const ADA: Me = {
  account: { id: "account-1", email: "ada@example.edu", name: "Ada" },
  plan: "none",
  interval: null,
  periodEnd: null,
  ending: false,
};
const first = { id: "first", config: CONFIG };
const second = { id: "second", config: CONFIG };

const signedOut = AccountState.SignedOut({ notice: "none" });
const waiting = AccountState.SigningIn({ attempt: first });
const loading = AccountState.SignedIn({ account: AccountRead.Loading() });
const read = AccountState.SignedIn({
  account: AccountRead.Read({ me: ADA, failure: "none" }),
});

const started = AccountEvent.SignInStarted({ attempt: second });
const cancelled = AccountEvent.SignInCancelled();
const firstFailed = AccountEvent.AttemptEnded({
  attempt: "first",
  notice: "failed",
});
const firstSucceeded = AccountEvent.AttemptSucceeded({ attempt: "first" });
const otherSucceeded = AccountEvent.AttemptSucceeded({ attempt: "other" });
const otherFailed = AccountEvent.AttemptEnded({
  attempt: "other",
  notice: "failed",
});
const loaded = AccountEvent.AccountLoaded({ me: ADA });
const loadFailed = AccountEvent.AccountLoadFailed({ failure: "connection" });
const ended = AccountEvent.SessionEnded();

describe("the transitions of the account state", () => {
  it.each<[string, AccountState, Event, AccountState]>([
    [
      "starts a sign-in from the signed-out state",
      signedOut,
      started,
      AccountState.SigningIn({ attempt: second }),
    ],
    ["cancels the sign-in that waits", waiting, cancelled, signedOut],
    [
      "ends the attempt that waits with its failure",
      waiting,
      firstFailed,
      AccountState.SignedOut({ notice: "failed" }),
    ],
    ["signs in for the attempt that waits", waiting, firstSucceeded, loading],
    ["shows the account that was read", loading, loaded, read],
    [
      "shows the failure of the first read",
      loading,
      loadFailed,
      AccountState.SignedIn({
        account: AccountRead.Unread({ failure: "connection" }),
      }),
    ],
    [
      "keeps the last account beside the failure of a later read",
      read,
      loadFailed,
      AccountState.SignedIn({
        account: AccountRead.Read({ me: ADA, failure: "connection" }),
      }),
    ],
    [
      "signs out when the session ended",
      read,
      ended,
      AccountState.SignedOut({ notice: "ended" }),
    ],
  ])("%s", (...[, state, event, next]) => {
    expect(transition(state, event)).toEqual(Option.some(next));
  });

  it.each<[string, AccountState, Event]>([
    ["a sign-in that starts while another waits", waiting, started],
    ["a sign-in that starts while signed in", read, started],
    ["a Cancel while signed out", signedOut, cancelled],
    ["a Cancel while signed in", read, cancelled],
    ["the success of an attempt that does not wait", waiting, otherSucceeded],
    ["the failure of an attempt that does not wait", waiting, otherFailed],
    ["the success of an attempt after a Cancel", signedOut, firstSucceeded],
    ["the failure of an attempt after a Cancel", signedOut, firstFailed],
    ["the success of an attempt while signed in", read, firstSucceeded],
    ["an account read while signed out", signedOut, loaded],
    ["an account read while a sign-in waits", waiting, loaded],
    ["a failed read while signed out", signedOut, loadFailed],
    ["the end of a session while a sign-in waits", waiting, ended],
    ["the end of a session while signed out", signedOut, ended],
  ])("leaves the state as it is for %s", (...[, state, event]) => {
    expect(transition(state, event)).toEqual(Option.none());
  });
});
