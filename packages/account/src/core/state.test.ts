import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import type { AccountPage } from "@zotlit/device-grant/cloud.ts";
import type { TraceNames, TraceStep } from "@zotlit/shared/machine/replay";
import { fromTrace, replay } from "@zotlit/shared/machine/replay";

import { SignOutState } from "./sign-out.ts";
import type { AccountEvent as Event } from "./state.ts";
import {
  AccountEvent,
  AccountMachine,
  AccountState,
  AccountRead,
  accountStateOf,
  lastReadOf,
  RowState,
  transition,
  Via,
  Warning,
} from "./state.ts";

import { ACCOUNT_ROW_ID, accountRows } from "#obsidian/page-model.ts";

const CONFIG = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};
const ADA: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: null,
  storage: null,
};
const GRACE: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "grace@example.edu",
  name: "Grace",
  plan_ends_at: null,
  storage: null,
};
const first = { id: "first", config: CONFIG, via: Via.Browser() };
const second = { id: "second", config: CONFIG, via: Via.Browser() };

const signedOut = RowState.SignedOut({ notice: "none" });
const waiting = RowState.SigningIn({ attempt: first });
const loading = RowState.SignedIn({
  session: "first",
  account: AccountRead.Loading({ last: Option.none() }),
});
const read = RowState.SignedIn({
  session: "first",
  account: AccountRead.Read({ me: ADA, warning: Warning.None() }),
});
const reloading = RowState.SignedIn({
  session: "first",
  account: AccountRead.Loading({ last: Option.some(ADA) }),
});

const started = AccountEvent.SignInStarted({
  attempt: "second",
  config: CONFIG,
  via: "browser",
});
const cancelled = AccountEvent.AttemptEnded({
  attempt: "first",
  notice: "cancelled",
});
const otherCancelled = AccountEvent.AttemptEnded({
  attempt: "other",
  notice: "cancelled",
});
const firstFailed = AccountEvent.AttemptEnded({
  attempt: "first",
  notice: "failed",
});
const firstSucceeded = AccountEvent.AttemptSucceeded({ attempt: "first" });
const otherSucceeded = AccountEvent.AttemptSucceeded({ attempt: "other" });
const loaded = AccountEvent.AccountLoaded({ session: "first", me: ADA });
const loadFailed = AccountEvent.AccountLoadFailed({
  session: "first",
  warning: Warning.Connection(),
});
const ended = AccountEvent.SessionEndedByServer({
  end: "endedByServer",
});
const restored = AccountEvent.SessionRestored({ session: "first" });
const signOut = AccountEvent.SignOutRequested();

const RETRY_AT = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-07T09:30:00Z"),
);
const tooMany = (wait: "running" | "ended") =>
  Warning.TooMany({ retryAt: RETRY_AT, wait });
const unavailable = (wait: "running" | "ended") =>
  Warning.Unavailable({ retryAt: RETRY_AT, wait });
const readWith = (warning: Warning) =>
  RowState.SignedIn({
    session: "first",
    account: AccountRead.Read({ me: ADA, warning }),
  });
const checkAgain = AccountEvent.YouCheckAgain();
const retryTimePasses = AccountEvent.RetryTimePasses({ retryAt: RETRY_AT });
const startTimePasses = AccountEvent.StartTimePasses({
  attempt: "second",
  retryAt: RETRY_AT,
});

const CODE = {
  userCode: "WDJBMJHT",
  verificationUri: "https://account.test/device" as AccountPage,
  verificationUriComplete:
    "https://account.test/device?user_code=WDJBMJHT" as AccountPage,
};
const gettingCode = RowState.SigningIn({
  attempt: { id: "second", config: CONFIG, via: Via.Getting() },
});
const shownCode = RowState.SigningIn({
  attempt: { id: "second", config: CONFIG, via: Via.Shown({ code: CODE }) },
});
const refusedCode = (wait: "running" | "ended") =>
  RowState.SigningIn({
    attempt: {
      id: "second",
      config: CONFIG,
      via: Via.Refused({ kind: "limit", retryAt: RETRY_AT, wait }),
    },
  });

describe("the transitions of the account state", () => {
  it.each<[string, RowState, Event, RowState]>([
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
      RowState.SignedIn({
        session: "first",
        account: AccountRead.Unread({ warning: Warning.Other() }),
      }),
      checkAgain,
      loading,
    ],
    [
      "keeps the last account beside the refusal of the read after Check again",
      reloading,
      AccountEvent.AccountLoadFailed({
        session: "first",
        warning: tooMany("running"),
      }),
      readWith(tooMany("running")),
    ],
    [
      "shows the account that the read after Check again gives",
      reloading,
      AccountEvent.AccountLoaded({ session: "first", me: GRACE }),
      RowState.SignedIn({
        session: "first",
        account: AccountRead.Read({ me: GRACE, warning: Warning.None() }),
      }),
    ],
    [
      "keeps the last account beside a refusal with its time",
      read,
      AccountEvent.AccountLoadFailed({
        session: "first",
        warning: tooMany("running"),
      }),
      readWith(tooMany("running")),
    ],
    [
      "ends the wait of a refusal",
      readWith(tooMany("running")),
      retryTimePasses,
      readWith(tooMany("ended")),
    ],
    [
      "ends the wait of an unavailable cloud",
      RowState.SignedIn({
        session: "first",
        account: AccountRead.Unread({ warning: unavailable("running") }),
      }),
      retryTimePasses,
      RowState.SignedIn({
        session: "first",
        account: AccountRead.Unread({ warning: unavailable("ended") }),
      }),
    ],
    [
      "starts a sign-in from the signed-out state",
      signedOut,
      started,
      RowState.SigningIn({ attempt: second }),
    ],
    [
      "cancels the sign-in that waits with the cancelled line",
      waiting,
      cancelled,
      RowState.SignedOut({ notice: "cancelled" }),
    ],
    [
      "ends the attempt that waits with its failure",
      waiting,
      firstFailed,
      RowState.SignedOut({ notice: "failed" }),
    ],
    ["signs in for the attempt that waits", waiting, firstSucceeded, loading],
    ["shows the account that was read", loading, loaded, read],
    [
      "shows the failure of the first read",
      loading,
      loadFailed,
      RowState.SignedIn({
        session: "first",
        account: AccountRead.Unread({ warning: Warning.Connection() }),
      }),
    ],
    [
      "keeps the last account beside the failure of a later read",
      read,
      loadFailed,
      RowState.SignedIn({
        session: "first",
        account: AccountRead.Read({ me: ADA, warning: Warning.Connection() }),
      }),
    ],
    ["shows a restored session as loading", signedOut, restored, loading],
    [
      "switches a browser sign-in to a code and gets the code, with no signed-out step between them",
      waiting,
      AccountEvent.SwitchedToCode({ attempt: "second", config: CONFIG }),
      RowState.SigningIn({
        attempt: { id: "second", config: CONFIG, via: Via.Getting() },
      }),
    ],
    [
      "starts a code sign-in that gets its code",
      signedOut,
      AccountEvent.SignInStarted({
        attempt: "second",
        config: CONFIG,
        via: "code",
      }),
      gettingCode,
    ],
    [
      "shows the code that the cloud issued",
      gettingCode,
      AccountEvent.CodeIssued({ attempt: "second", code: CODE }),
      RowState.SigningIn({
        attempt: {
          id: "second",
          config: CONFIG,
          via: Via.Shown({ code: CODE }),
        },
      }),
    ],
    [
      "shows the time to try again when the cloud refuses the code",
      gettingCode,
      AccountEvent.CodeRefused({
        attempt: "second",
        kind: "limit",
        retryAt: RETRY_AT,
      }),
      refusedCode("running"),
    ],
    [
      "ends the wait of a refused code",
      refusedCode("running"),
      startTimePasses,
      refusedCode("ended"),
    ],
    [
      "starts a new code sign-in after the wait of a refused code",
      refusedCode("ended"),
      AccountEvent.SignInStarted({
        attempt: "third",
        config: CONFIG,
        via: "code",
      }),
      RowState.SigningIn({
        attempt: { id: "third", config: CONFIG, via: Via.Getting() },
      }),
    ],
    [
      "ends a code sign-in when its code expires",
      RowState.SigningIn({
        attempt: {
          id: "second",
          config: CONFIG,
          via: Via.Shown({ code: CODE }),
        },
      }),
      AccountEvent.AttemptEnded({ attempt: "second", notice: "codeExpired" }),
      RowState.SignedOut({ notice: "codeExpired" }),
    ],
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
      RowState.SignedOut({ notice: "none", end: "endedByServer" }),
    ],
  ])("%s", (...[, state, event, next]) => {
    expect(transition(state, event)).toEqual(Option.some(next));
  });

  it.each<[string, RowState, Event]>([
    ["a sign-in that starts while another waits", waiting, started],
    ["a Cancel of an attempt that does not wait", waiting, otherCancelled],
    ["the success of an attempt that does not wait", waiting, otherSucceeded],
    ["the success of an attempt after a Cancel", signedOut, firstSucceeded],
    ["an account read while a sign-in waits", waiting, loaded],
    [
      "an account read for a session that ended",
      loading,
      AccountEvent.AccountLoaded({ session: "other", me: GRACE }),
    ],
    [
      "a failed read for a session that ended",
      read,
      AccountEvent.AccountLoadFailed({
        session: "other",
        warning: Warning.Connection(),
      }),
    ],
    ["the end of a session while signed out", signedOut, ended],
    ["a restored session while a sign-in waits", waiting, restored],
    ["a restored session while signed in", read, restored],
    ["a sign-out while signed out", signedOut, signOut],
    ["a sign-out while a sign-in waits", waiting, signOut],
    ["a Check again while the account loads", loading, checkAgain],
    ["a Check again during the wait", readWith(tooMany("running")), checkAgain],
    [
      "a Check again when ZotLit needs an update",
      readWith(Warning.UpdateRequired()),
      checkAgain,
    ],
    ["the end of a wait with no wait", read, retryTimePasses],
    [
      "the end of a wait that ended",
      readWith(tooMany("ended")),
      retryTimePasses,
    ],
    [
      "the end of a read wait during the wait of a refused code",
      refusedCode("running"),
      retryTimePasses,
    ],
    [
      "the end of a code wait during the wait of a read refusal",
      readWith(tooMany("running")),
      startTimePasses,
    ],
    [
      "the end of the code wait of another attempt",
      refusedCode("running"),
      AccountEvent.StartTimePasses({ attempt: "first", retryAt: RETRY_AT }),
    ],
    [
      "the end of a code wait at another time",
      refusedCode("running"),
      AccountEvent.StartTimePasses({
        attempt: "second",
        retryAt: RETRY_AT - 60_000,
      }),
    ],
    [
      "the end of a read wait at another time",
      readWith(tooMany("running")),
      AccountEvent.RetryTimePasses({ retryAt: RETRY_AT - 60_000 }),
    ],
    [
      "a code sign-in that starts during the wait of a refused code",
      refusedCode("running"),
      started,
    ],
    [
      "a switch to a code while a code is shown",
      shownCode,
      AccountEvent.SwitchedToCode({ attempt: "third", config: CONFIG }),
    ],
    [
      "a code for another attempt",
      gettingCode,
      AccountEvent.CodeIssued({ attempt: "other", code: CODE }),
    ],
    [
      "a code for a browser sign-in",
      waiting,
      AccountEvent.CodeIssued({ attempt: "first", code: CODE }),
    ],
    [
      "a refused code while a code is shown",
      shownCode,
      AccountEvent.CodeRefused({
        attempt: "second",
        kind: "limit",
        retryAt: RETRY_AT,
      }),
    ],
  ])("leaves the state as it is for %s", (...[, state, event]) => {
    expect(transition(state, event)).toEqual(Option.none());
  });
});

const OUT_ROW =
  "'The sign-in page opens in your browser.' [Sign in] [Use a code]";
const LOADING_ROW = "'Loading your account' [Sign out]";
const ENDED_ROW =
  "'This vault is signed out of ZotLit Cloud. Sign in again.' [Sign in] [Manage account]";
const CONNECTION_ROW =
  "Signed in + 'Cannot connect to ZotLit Cloud. Check your internet connection.' [Check again]";

const viewOf = (state: RowState) => accountStateOf(state, SignOutState.None());

describe("the account state that the vault shows", () => {
  it.each<[string, RowState, SignOutState, boolean]>([
    ["while a revocation waits", signedOut, SignOutState.Queued(), true],
    ["after the revocation settled", signedOut, SignOutState.Done(), false],
  ])(
    "gives the pending line of a signed-out vault %s",
    (...[, row, vault, pending]) => {
      const shown = accountStateOf(row, vault);
      expect(shown._tag === "SignedOut" && shown.revocationPending).toBe(
        pending,
      );
    },
  );

  it("keeps a sign-in or a signed-in vault as the row gives it", () => {
    expect(accountStateOf(waiting, SignOutState.Queued())).toEqual(waiting);
    expect(accountStateOf(read, SignOutState.Queued())).toEqual(
      AccountState.SignedIn({ account: read.account }),
    );
  });
});

const TOO_MANY_ROW =
  "Signed in + 'Too many requests. Try again at HH:MM.' [Check again off until then]";
const UNAVAILABLE_ROW =
  "Signed in + 'ZotLit Cloud is not available now. Try again at HH:MM.' [Check again off until then]";
const UPDATE_ROW =
  "Signed in + 'Update ZotLit to use your account.' [Check again off]";

const WARNINGS: Readonly<Record<string, (wait: "running") => Warning>> = {
  tooMany,
  unavailable,
  updateRequired: () => Warning.UpdateRequired(),
  other: () => Warning.Other(),
  connection: () => Warning.Connection(),
};

const modelViewOf = (values: Readonly<Record<string, string>>) =>
  values["row"] === "warn"
    ? `warn.${values["warning"]}`
    : (values["row"] ?? "");

const failedWith = (values: Readonly<Record<string, string>>) =>
  AccountEvent.AccountLoadFailed({
    session: "first",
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
    RetryTimePasses: () => retryTimePasses,
    YouSignOut: () => signOut,
    TokenAnswerLost: (values) => failedWith(values),
    NoAnswer: (values) => failedWith(values),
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
};

const BUTTONS: Readonly<Record<string, string>> = {
  refresh: "checkAgain",
  "manage-account": "manage",
  "sign-out": "signOut",
  "sign-in": "signIn",
  continue: "continue",
  "use-code": "useCode",
  cancel: "cancel",
};

const buttonsShown = (state: RowState) =>
  accountRows(viewOf(state))
    .filter(({ id }) => id === ACCOUNT_ROW_ID)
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
      return values["Vault A"] === OUT_ROW
        ? ["signIn", "useCode"]
        : ["signIn", "manage"];
  }
};

const rowStateOf = (state: RowState) => {
  if (state._tag !== "SignedIn") return state._tag;
  const { account } = state;
  const read = Option.isSome(lastReadOf(account)) ? "Read" : "Unread";
  const shownNow =
    account._tag === "Loading" ? "Loading" : account.warning._tag;
  return shownNow === "None"
    ? `SignedIn.${read}`
    : `SignedIn.${read}.${shownNow}`;
};

const replayedRows = (trace: readonly TraceStep[], from: RowState) => {
  const withView = trace.map(({ action, values }) => ({
    action,
    values: { ...values, view: modelViewOf(values) },
  }));
  const steps = fromTrace(withView, rows);
  const states = replay(
    AccountMachine,
    steps.map(({ event }) => event),
    from,
  ).slice(1);
  return {
    expected: steps.map(({ state }, index) => ({
      state,
      buttons: modelButtons(trace[index]?.values ?? {}).toSorted((a, b) =>
        a.localeCompare(b),
      ),
    })),
    shown: states.map((state) => ({
      state: rowStateOf(state),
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
    expect(shown[1]?.buttons).not.toContain("checkAgain");
  });

  it("Tokens-neg-resendWindow: a lost refresh answer shows the connection line and keeps the row Signed in, and a resend that the cloud refuses ends the vault with the neutral text", () => {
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
          action: "YouCheckAgain",
          values: { row: "loading", "Vault A": LOADING_ROW },
        },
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
          action: "YouCheckAgain",
          values: { row: "loading", "Vault A": LOADING_ROW },
        },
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
