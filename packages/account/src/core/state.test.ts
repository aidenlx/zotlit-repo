import { DateTime, Option } from "effect";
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
  lastReadOf,
  transition,
  Warning,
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
const GRACE: Me = {
  account: { id: "account-1", email: "grace@example.edu", name: "Grace" },
  planUntil: null,
};
const first = { id: "first", config: CONFIG };
const second = { id: "second", config: CONFIG };

const signedOut = AccountState.SignedOut({ notice: "none" });
const waiting = AccountState.SigningIn({ attempt: first });
const loading = AccountState.SignedIn({
  account: AccountRead.Loading({ last: Option.none() }),
});
const read = AccountState.SignedIn({
  account: AccountRead.Read({ me: ADA, warning: Warning.None() }),
});
const reloading = AccountState.SignedIn({
  account: AccountRead.Loading({ last: Option.some(ADA) }),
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
const loadFailed = AccountEvent.AccountLoadFailed({
  warning: Warning.Connection(),
});
const ended = AccountEvent.SessionEndedByServer();
const restored = AccountEvent.SessionRestored();
const signOut = AccountEvent.SignOutRequested({ notice: "none" });
const renewalLost = AccountEvent.RenewalLost();
const connectionLost = AccountState.SignedOut({ notice: "connectionLost" });

const RETRY_AT = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-07T09:30:00Z"),
);
const tooMany = (wait: "running" | "ended") =>
  Warning.TooMany({ retryAt: RETRY_AT, wait });
const unavailable = (wait: "running" | "ended") =>
  Warning.Unavailable({ retryAt: RETRY_AT, wait });
const readWith = (warning: Warning) =>
  AccountState.SignedIn({ account: AccountRead.Read({ me: ADA, warning }) });
const checkAgain = AccountEvent.YouCheckAgain();
const waitEnded = AccountEvent.WaitEnded();

describe("the transitions of the account state", () => {
  it.each<[string, AccountState, Event, AccountState]>([
    [
      "reads the account again at Check again and keeps the last read while it loads",
      read,
      checkAgain,
      reloading,
    ],
    [
      "reads the account again at Check again after a failed read",
      readWith(Warning.Other()),
      checkAgain,
      reloading,
    ],
    [
      "reads the account again at Check again after the wait ended",
      readWith(tooMany("ended")),
      checkAgain,
      reloading,
    ],
    [
      "reads the account again at Check again with no last read when the first read failed",
      AccountState.SignedIn({
        account: AccountRead.Unread({ warning: Warning.Other() }),
      }),
      checkAgain,
      loading,
    ],
    [
      "keeps the last account beside the refusal of the read after Check again",
      reloading,
      AccountEvent.AccountLoadFailed({ warning: tooMany("running") }),
      readWith(tooMany("running")),
    ],
    [
      "shows the account that the read after Check again gives",
      reloading,
      AccountEvent.AccountLoaded({ me: GRACE }),
      AccountState.SignedIn({
        account: AccountRead.Read({ me: GRACE, warning: Warning.None() }),
      }),
    ],
    [
      "keeps the last account beside a refusal with its time",
      read,
      AccountEvent.AccountLoadFailed({ warning: tooMany("running") }),
      readWith(tooMany("running")),
    ],
    [
      "ends the wait of a refusal",
      readWith(tooMany("running")),
      waitEnded,
      readWith(tooMany("ended")),
    ],
    [
      "ends the wait of an unavailable cloud",
      AccountState.SignedIn({
        account: AccountRead.Unread({ warning: unavailable("running") }),
      }),
      waitEnded,
      AccountState.SignedIn({
        account: AccountRead.Unread({ warning: unavailable("ended") }),
      }),
    ],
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
        account: AccountRead.Unread({ warning: Warning.Connection() }),
      }),
    ],
    [
      "keeps the last account beside the failure of a later read",
      read,
      loadFailed,
      AccountState.SignedIn({
        account: AccountRead.Read({ me: ADA, warning: Warning.Connection() }),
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
      AccountState.SignedOut({ notice: "endedByServer" }),
    ],
    [
      "signs out with the lost connection when a renewal has no answer for 5 s",
      readWith(Warning.Connection()),
      renewalLost,
      connectionLost,
    ],
    [
      "signs out with the lost connection while the account loads",
      reloading,
      renewalLost,
      connectionLost,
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
    ["a Check again while the account loads", loading, checkAgain],
    ["a Check again while the account loads again", reloading, checkAgain],
    ["a Check again while signed out", signedOut, checkAgain],
    ["a Check again during the wait", readWith(tooMany("running")), checkAgain],
    [
      "a Check again during the wait of an unavailable cloud",
      readWith(unavailable("running")),
      checkAgain,
    ],
    [
      "a Check again when ZotLit needs an update",
      readWith(Warning.UpdateRequired()),
      checkAgain,
    ],
    ["the end of a wait with no wait", read, waitEnded],
    ["the end of a wait that ended", readWith(tooMany("ended")), waitEnded],
    ["the end of a wait while the account loads", loading, waitEnded],
    ["the end of a wait while the account loads again", reloading, waitEnded],
    ["a lost renewal while signed out", signedOut, renewalLost],
    ["a lost renewal while a sign-in waits", waiting, renewalLost],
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
const CONNECTION_ROW = "Signed in + 'No connection.' [Check again]";
const CONNECTION_LOST_ROW =
  "'ZotLit lost the connection and could not keep you signed in. Sign in again.' [Sign in]";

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
      [ENDED_ROW]: "settings_account_signed_out_by_server",
    },
  },
};

const TEXTS: Readonly<Record<string, string>> = {
  settings_account_signed_in_as: identityText(ADA),
  settings_account_sign_in_desc: m.settings_account_sign_in_desc(),
  settings_account_loading_desc: m.settings_account_loading_desc(),
  settings_account_signed_out_by_server:
    m.settings_account_signed_out_by_server(),
  settings_account_connection_lost: m.settings_account_connection_lost(),
};

const textOf = (state: AccountState) =>
  accountRows(state).map(
    ({ warning, status, desc }) => warning ?? status ?? desc,
  )[0] ?? "";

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

const TOO_MANY_ROW =
  "Signed in + 'Too many requests. Try again at HH:MM.' [Check again off until then]";
const UNAVAILABLE_ROW =
  "Signed in + 'ZotLit Cloud is not available now. Try again at HH:MM.' [Check again off until then]";
const UPDATE_ROW =
  "Signed in + 'Update ZotLit to use your account.' [Check again off]";

const ROW_TEXTS: Readonly<Record<string, string>> = {
  ...TEXTS,
  settings_account_too_many_requests: m.settings_account_too_many_requests({
    time: RETRY_AT,
  }),
  settings_account_unavailable: m.settings_account_unavailable({
    time: RETRY_AT,
  }),
  settings_account_update_required: m.settings_account_update_required(),
  settings_account_load_failed_connection:
    m.settings_account_load_failed_connection(),
};

const WARNINGS: Readonly<Record<string, (wait: "running") => Warning>> = {
  tooMany,
  unavailable,
  updateRequired: () => Warning.UpdateRequired(),
  other: () => Warning.Other(),
  connection: () => Warning.Connection(),
};

const viewOf = (values: Readonly<Record<string, string>>) =>
  values["row"] === "warn"
    ? `warn.${values["warning"]}`
    : (values["row"] ?? "");

const failedWith = (values: Readonly<Record<string, string>>) =>
  AccountEvent.AccountLoadFailed({
    warning: (WARNINGS[values["warning"] ?? ""] ?? WARNINGS["other"]!)(
      "running",
    ),
  });

const rows: TraceNames<Event> = {
  variable: "view",
  events: {
    YouCheckAgain: () => checkAgain,
    MeAnswered: (values) =>
      values["row"] === "read" ? loaded : failedWith(values),
    TokenAnswered: (values) =>
      values["row"] === "out" ? ended : failedWith(values),
    RetryTimePasses: () => waitEnded,
    YouSignOut: () => signOut,
    TokenAnswerLost: (values) => failedWith(values),
    NoAnswer: (values) => failedWith(values),
    HalfWindowPasses: () => renewalLost,
  },
  states: {
    out: "SignedOut",
    loading: "SignedIn.Read.Loading",
    read: "SignedIn.Read",
    "warn.tooMany": "SignedIn.Read.TooMany",
    "warn.unavailable": "SignedIn.Read.Unavailable",
    "warn.updateRequired": "SignedIn.Read.UpdateRequired",
    "warn.other": "SignedIn.Read.Other",
    "warn.connection": "SignedIn.Read.Connection",
  },
  messages: {
    variable: "Vault A",
    keys: {
      [READ_ROW]: "settings_account_signed_in_as",
      [OUT_ROW]: "settings_account_sign_in_desc",
      [LOADING_ROW]: "settings_account_loading_desc",
      [ENDED_ROW]: "settings_account_signed_out_by_server",
      [CONNECTION_LOST_ROW]: "settings_account_connection_lost",
      [CONNECTION_ROW]: "settings_account_load_failed_connection",
      [TOO_MANY_ROW]: "settings_account_too_many_requests",
      [UNAVAILABLE_ROW]: "settings_account_unavailable",
      [UPDATE_ROW]: "settings_account_update_required",
    },
  },
};

const BUTTONS: Readonly<Record<string, string>> = {
  refresh: "checkAgain",
  "manage-account": "manage",
  "sign-out": "signOut",
  "sign-in": "signIn",
  continue: "continue",
};

const buttonsShown = (state: AccountState) =>
  accountRows(state)
    .flatMap(({ actions }) => actions ?? [])
    .filter((action) => !("disabled" in action && action.disabled))
    .map(({ kind }) => BUTTONS[kind] ?? kind)
    .toSorted((a, b) => a.localeCompare(b));

const modelButtons = (values: Readonly<Record<string, string>>) => {
  switch (values["row"]) {
    case "loading":
      return ["signOut"];
    case "read":
      return ["checkAgain", "manage", "signOut"];
    case "warn":
      return values["waitOn"] === "TRUE" ||
        values["warning"] === "updateRequired"
        ? ["manage", "signOut"]
        : ["checkAgain", "manage", "signOut"];
    default:
      return ["signIn"];
  }
};

const rowStateOf = (state: AccountState) => {
  if (state._tag !== "SignedIn") return state._tag;
  const { account } = state;
  const read = Option.isSome(lastReadOf(account)) ? "Read" : "Unread";
  const shownNow =
    account._tag === "Loading" ? "Loading" : account.warning._tag;
  return shownNow === "None"
    ? `SignedIn.${read}`
    : `SignedIn.${read}.${shownNow}`;
};

const replayedRows = (trace: readonly TraceStep[], from: AccountState) => {
  const withView = trace.map(({ action, values }) => ({
    action,
    values: { ...values, view: viewOf(values) },
  }));
  const steps = fromTrace(withView, rows);
  const states = replay(
    AccountMachine,
    steps.map(({ event }) => event),
    from,
  ).slice(1);
  return {
    expected: steps.map(({ state, message }, index) => ({
      state,
      text: Option.map(message, (key) => ROW_TEXTS[key]),
      buttons: modelButtons(trace[index]?.values ?? {}).toSorted((a, b) =>
        a.localeCompare(b),
      ),
    })),
    shown: states.map((state, index) => ({
      state: rowStateOf(state),
      text: Option.map(steps[index]?.message ?? Option.none(), () =>
        textOf(state),
      ),
      buttons: buttonsShown(state),
    })),
  };
};

describe("the account row replays the paths of the Tokens model", () => {
  it("chart-tk: a 429 shows its time with Check again off until the wait ends, then a 503 does the same, a 426 asks for an update, and invalid_grant signs out with the neutral text", () => {
    const { expected, shown } = replayedRows(
      [
        {
          action: "YouCheckAgain",
          values: { row: "loading", "Vault A": LOADING_ROW },
        },
        {
          action: "MeAnswered",
          values: {
            row: "warn",
            warning: "tooMany",
            waitOn: "TRUE",
            "Vault A": TOO_MANY_ROW,
          },
        },
        {
          action: "RetryTimePasses",
          values: {
            row: "warn",
            warning: "tooMany",
            waitOn: "FALSE",
            "Vault A": TOO_MANY_ROW,
          },
        },
        {
          action: "YouCheckAgain",
          values: { row: "loading", "Vault A": LOADING_ROW },
        },
        {
          action: "MeAnswered",
          values: {
            row: "warn",
            warning: "unavailable",
            waitOn: "TRUE",
            "Vault A": UNAVAILABLE_ROW,
          },
        },
        {
          action: "RetryTimePasses",
          values: {
            row: "warn",
            warning: "unavailable",
            waitOn: "FALSE",
            "Vault A": UNAVAILABLE_ROW,
          },
        },
        {
          action: "YouCheckAgain",
          values: { row: "loading", "Vault A": LOADING_ROW },
        },
        {
          action: "MeAnswered",
          values: {
            row: "warn",
            warning: "updateRequired",
            waitOn: "FALSE",
            "Vault A": UPDATE_ROW,
          },
        },
        {
          action: "YouSignOut",
          values: { row: "out", "Vault A": OUT_ROW },
        },
      ],
      read,
    );
    expect(shown).toEqual(expected);
  });

  it("chart-tk: the refresh answers 429 and the row shows its time, then invalid_grant signs out with the neutral text", () => {
    const { expected, shown } = replayedRows(
      [
        {
          action: "TokenAnswered",
          values: {
            row: "warn",
            warning: "tooMany",
            waitOn: "TRUE",
            "Vault A": TOO_MANY_ROW,
          },
        },
        {
          action: "RetryTimePasses",
          values: {
            row: "warn",
            warning: "tooMany",
            waitOn: "FALSE",
            "Vault A": TOO_MANY_ROW,
          },
        },
        {
          action: "YouCheckAgain",
          values: { row: "loading", "Vault A": LOADING_ROW },
        },
        {
          action: "TokenAnswered",
          values: { row: "out", "Vault A": ENDED_ROW },
        },
      ],
      read,
    );
    expect(shown).toEqual(expected);
  });

  it("Tokens-neg-noLoadingButtons: the row that loads after Check again keeps Sign out", () => {
    const { expected, shown } = replayedRows(
      [
        {
          action: "YouCheckAgain",
          values: { row: "loading", "Vault A": LOADING_ROW },
        },
      ],
      read,
    );
    expect(shown).toEqual(expected);
    expect(shown[0]?.buttons).not.toEqual([]);
  });

  it("Tokens-neg-noRetryAt: a refused read shows the time to try again and keeps Check again off until then", () => {
    const { expected, shown } = replayedRows(
      [
        {
          action: "YouCheckAgain",
          values: { row: "loading", "Vault A": LOADING_ROW },
        },
        {
          action: "MeAnswered",
          values: {
            row: "warn",
            warning: "tooMany",
            waitOn: "TRUE",
            "Vault A": TOO_MANY_ROW,
          },
        },
      ],
      read,
    );
    expect(shown).toEqual(expected);
    const text = Option.getOrThrow(shown[1]?.text ?? Option.none());
    expect(text).toContain(
      new Intl.DateTimeFormat("en", { timeStyle: "short" }).format(RETRY_AT),
    );
    expect(shown[1]?.buttons).not.toContain("checkAgain");
  });

  it("Tokens-neg-causesText: the vault that the cloud ended names no cause", () => {
    const { expected, shown } = replayedRows(
      [
        {
          action: "TokenAnswered",
          values: { row: "out", "Vault A": ENDED_ROW },
        },
      ],
      loading,
    );
    expect(shown).toEqual(expected);
    const text = Option.getOrThrow(shown[0]?.text ?? Option.none());
    for (const cause of [
      "reset",
      "password",
      "delete",
      "everywhere",
      "all vaults",
    ])
      expect(text.toLowerCase()).not.toContain(cause);
  });
  it("Tokens-design: a lost refresh answer shows the connection line, and 5 s later the row signs out with the lost-connection text", () => {
    const { expected, shown } = replayedRows(
      [
        {
          action: "TokenAnswerLost",
          values: {
            row: "warn",
            warning: "connection",
            waitOn: "FALSE",
            "Vault A": CONNECTION_ROW,
          },
        },
        {
          action: "HalfWindowPasses",
          values: {
            row: "out",
            notice: "connLost",
            "Vault A": CONNECTION_LOST_ROW,
          },
        },
      ],
      reloading,
    );
    expect(shown).toEqual(expected);
  });

  it("Tokens-alt-family: vault A ends with the lost-connection text that the family option also shows, and needs no reuse at the cloud", () => {
    const { expected, shown } = replayedRows(
      [
        {
          action: "NoAnswer",
          values: {
            row: "warn",
            warning: "connection",
            waitOn: "FALSE",
            "Vault A": CONNECTION_ROW,
          },
        },
        {
          action: "HalfWindowPasses",
          values: {
            row: "out",
            notice: "connLost",
            "Vault A": CONNECTION_LOST_ROW,
          },
        },
      ],
      reloading,
    );
    expect(shown).toEqual(expected);
    expect(shown.at(-1)?.text).not.toEqual(
      Option.some(m.settings_account_signed_out_by_server()),
    );
  });

  it("Tokens-residual-autoDrop-slow-noC8: accepted: a resend that reaches the cloud after its window ends the vault with the neutral text", () => {
    const { expected, shown } = replayedRows(
      [
        {
          action: "TokenAnswered",
          values: { row: "out", notice: "ended", "Vault A": ENDED_ROW },
        },
      ],
      reloading,
    );
    expect(shown).toEqual(expected);
  });
});
