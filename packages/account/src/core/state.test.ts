import { Option } from "effect";
import { describe, expect, it } from "vitest";

import type { Me } from "@zotlit/cloud-contract";
import type {
  TraceNames,
  TraceStep,
} from "@zotlit/plugin-kernel/worker/machine/replay.ts";
import {
  fromTrace,
  replay,
} from "@zotlit/plugin-kernel/worker/machine/replay.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { accountRows, identityText } from "./page-model.ts";
import type { AccountEvent as Event } from "./state.ts";
import {
  AccountEvent,
  AccountMachine,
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
  planUntil: null,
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
const cancelled = AccountEvent.SignInCancelled({ attempt: "first" });
const otherCancelled = AccountEvent.SignInCancelled({ attempt: "other" });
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
const restored = AccountEvent.SessionRestored();
const signOut = AccountEvent.SignOutRequested({ notice: "none" });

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
    ["shows a restored session as loading", signedOut, restored, loading],
    ["signs out on request, with no line", read, signOut, signedOut],
    [
      "signs out on request before the first read ends",
      loading,
      signOut,
      signedOut,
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
    ["a Cancel of an attempt that does not wait", waiting, otherCancelled],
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
    ["a restored session while a sign-in waits", waiting, restored],
    ["a restored session while signed in", read, restored],
    ["a sign-out while signed out", signedOut, signOut],
    ["a sign-out while a sign-in waits", waiting, signOut],
  ])("leaves the state as it is for %s", (...[, state, event]) => {
    expect(transition(state, event)).toEqual(Option.none());
  });
});

const shown = (state: AccountState) =>
  state._tag === "SignedIn" ? `SignedIn.${state.account._tag}` : state._tag;

const authorize: TraceNames<Event> = {
  variable: "row",
  events: {
    YouSelectSignIn: () => AccountEvent.SignInStarted({ attempt: first }),
    YouCancel: () => cancelled,
    ACallback: (values) =>
      values["row"] === "in" ? firstSucceeded : firstFailed,
    YouSignOut: () => signOut,
  },
  states: {
    out: "SignedOut",
    signingIn: "SigningIn",
    in: "SignedIn.Loading",
  },
};

const READ_ROW =
  "Signed in as {name} ({email}) [Check again] [Manage account] [Sign out]";
const OUT_ROW =
  "'The sign-in page opens in your browser.' [Sign in] [Use a code]";
const LOADING_ROW = "'Loading your account' [Sign out]";
const ENDED_ROW =
  "'ZotLit signed you out of this vault. Sign in again.' [Sign in]";

const tokens: TraceNames<Event> = {
  variable: "row",
  events: {
    FirstRead: () => loaded,
    TokenAnswered: () => ended,
    YouSignOut: () => signOut,
  },
  states: {
    out: "SignedOut",
    loading: "SignedIn.Loading",
    read: "SignedIn.Read",
  },
  messages: {
    variable: "Vault A",
    keys: {
      [READ_ROW]: "settings_account_signed_in_as",
      [OUT_ROW]: "settings_account_sign_in_desc",
      [LOADING_ROW]: "settings_account_loading_desc",
      [ENDED_ROW]: "settings_account_sign_in_ended",
    },
  },
};

const TEXTS: Readonly<Record<string, string>> = {
  settings_account_signed_in_as: identityText(ADA),
  settings_account_sign_in_desc: m.settings_account_sign_in_desc(),
  settings_account_loading_desc: m.settings_account_loading_desc(),
  settings_account_sign_in_ended: m.settings_account_sign_in_ended(),
};

const textOf = (state: AccountState) =>
  accountRows(state).map(({ warning, desc }) => warning ?? desc)[0];

const replayed = (
  trace: readonly TraceStep[],
  names: TraceNames<Event>,
  from: AccountState,
) => {
  const steps = fromTrace(trace, names);
  const states = replay(
    AccountMachine,
    steps.map(({ event }) => event),
    from,
  ).slice(1);
  return {
    expected: steps.map(({ state, message }) => ({
      state,
      text: Option.map(message, (key) => TEXTS[key]),
    })),
    shown: states.map((state, index) => ({
      state: shown(state),
      text: Option.map(steps[index]?.message ?? Option.none(), () =>
        textOf(state),
      ),
    })),
  };
};

describe("the account machine replays the paths of its models", () => {
  it("starts signed out with no line", () => {
    expect(AccountMachine.initial).toEqual(signedOut);
  });

  it("chart-az: signs in after a Cancel, signs out, and ends a failed callback signed out", () => {
    const { expected, shown } = replayed(
      [
        { action: "YouSelectSignIn", values: { row: "signingIn" } },
        { action: "YouCancel", values: { row: "out" } },
        { action: "YouSelectSignIn", values: { row: "signingIn" } },
        { action: "ACallback", values: { row: "in" } },
        { action: "YouSignOut", values: { row: "out" } },
        { action: "YouSelectSignIn", values: { row: "signingIn" } },
        { action: "ACallback", values: { row: "out" } },
      ],
      authorize,
      AccountMachine.initial,
    );
    expect(shown).toEqual(expected);
  });

  it("chart-tk: shows the account that was read, then signs out", () => {
    const { expected, shown } = replayed(
      [
        { action: "FirstRead", values: { row: "read", "Vault A": READ_ROW } },
        { action: "YouSignOut", values: { row: "out", "Vault A": OUT_ROW } },
      ],
      tokens,
      loading,
    );
    expect(shown).toEqual(expected);
  });

  it("chart-tk: signs out when the refresh answers invalid_grant", () => {
    const { expected, shown } = replayed(
      [
        {
          action: "TokenAnswered",
          values: { row: "out", "Vault A": ENDED_ROW },
        },
      ],
      tokens,
      loading,
    );
    expect(shown).toEqual(expected);
  });
});
