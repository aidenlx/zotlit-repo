import { Option, Redacted } from "effect";
import { describe, expect, it } from "vitest";

import type {
  TraceNames,
  TraceStep,
} from "@zotlit/plugin-kernel/worker/machine/replay.ts";
import {
  fromTrace,
  replay,
} from "@zotlit/plugin-kernel/worker/machine/replay.ts";

import type { TokensEvent as Event } from "./tokens.ts";
import {
  Mark,
  TokensEvent,
  TokensMachine,
  TokensState,
  transition,
} from "./tokens.ts";

const CONFIG = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};
const FIRST = { token: Redacted.make("first"), expiresAt: 900_000 };
const NEXT = { token: Redacted.make("next"), expiresAt: 1_800_000 };

const SENT_AT = 1_000;
const settled = Mark.Settled();
const marked = Mark.Unsettled({ firstSentAt: SENT_AT });

const none = TokensState.None();
const valid = TokensState.Valid({
  config: CONFIG,
  access: FIRST,
  meRead: "me",
});
const expired = TokensState.Expired({
  config: CONFIG,
  renewal: "idle",
  mark: settled,
  meRead: "me",
});
const refreshing = TokensState.Expired({
  config: CONFIG,
  renewal: "refresh",
  mark: settled,
  meRead: "me",
});
const unsettled = TokensState.Expired({
  config: CONFIG,
  renewal: "idle",
  mark: marked,
  meRead: "me",
});
const resending = TokensState.Expired({
  config: CONFIG,
  renewal: "refresh",
  mark: marked,
  meRead: "me",
});
const forced = TokensState.Expired({
  config: CONFIG,
  renewal: "refresh",
  mark: settled,
  meRead: "me2",
});
const renewed = TokensState.Valid({
  config: CONFIG,
  access: NEXT,
  meRead: "me",
});
const secondRead = TokensState.Valid({
  config: CONFIG,
  access: NEXT,
  meRead: "me2",
});

const restored = TokensEvent.SessionRestored({ config: CONFIG, mark: settled });
const restoredUnsettled = TokensEvent.SessionRestored({
  config: CONFIG,
  mark: marked,
});
const signedIn = TokensEvent.AttemptSucceeded({
  config: CONFIG,
  access: FIRST,
});
const expires = TokensEvent.AccessTokenAExpires();
const sent = TokensEvent.RefreshSent();
const answered = TokensEvent.TokenAnswered({ access: NEXT });
const noAnswer = TokensEvent.NoAnswer({ sentAt: SENT_AT });
const resendLost = TokensEvent.NoAnswer({ sentAt: SENT_AT + 600_000 });
const refused = TokensEvent.RefreshRefused();
const meAnswered = TokensEvent.MeAnswered();
const unauthorized = TokensEvent.MeUnauthorized();
const ended = TokensEvent.SessionEndedByServer();
const signOut = TokensEvent.SignOutRequested();

describe("the transitions of the token session", () => {
  it.each<[string, TokensState, Event, TokensState]>([
    ["holds a restored session with no access token", none, restored, expired],
    [
      "holds a restored session with the unsettled mark of its record",
      none,
      restoredUnsettled,
      unsettled,
    ],
    ["holds the tokens of a sign-in", none, signedIn, valid],
    ["marks an access token that expires as expired", valid, expires, expired],
    [
      "sends one refresh for an expired access token",
      expired,
      sent,
      refreshing,
    ],
    [
      "sends the same refresh token again while the unsettled mark is set",
      unsettled,
      sent,
      resending,
    ],
    [
      "holds the new access token when the refresh answers",
      refreshing,
      answered,
      renewed,
    ],
    [
      "clears the unsettled mark when a resent refresh answers",
      resending,
      answered,
      renewed,
    ],
    [
      "sets the unsettled mark when a refresh gets no answer",
      refreshing,
      noAnswer,
      unsettled,
    ],
    [
      "keeps the tokens and the time of the first send when a resent refresh gets no answer 10 minutes later",
      resending,
      resendLost,
      unsettled,
    ],
    [
      "drops the session when the cloud ends a resent refresh with invalid_grant",
      resending,
      ended,
      none,
    ],
    [
      "keeps the session with no mark when the cloud refuses the refresh for a time",
      refreshing,
      refused,
      expired,
    ],
    [
      "keeps the unsettled mark when the cloud refuses a resent refresh for a time",
      resending,
      refused,
      unsettled,
    ],
    [
      "sends one forced refresh when the cloud refuses the access token",
      valid,
      unauthorized,
      forced,
    ],
    [
      "holds the token of the forced refresh for the second read",
      forced,
      answered,
      secondRead,
    ],
    [
      "drops the session when the cloud refuses the token of the forced refresh",
      secondRead,
      unauthorized,
      none,
    ],
    [
      "takes a later refusal of the access token as a first one after the second read answers",
      secondRead,
      meAnswered,
      renewed,
    ],
    [
      "ends the forced refresh when it gets no answer",
      forced,
      noAnswer,
      unsettled,
    ],
    [
      "ends the forced refresh when the cloud refuses it for a time",
      forced,
      refused,
      expired,
    ],
    ["drops the session when the cloud ends it", refreshing, ended, none],
    ["drops a session that has no stored record", expired, ended, none],
    ["drops the tokens at a sign-out", valid, signOut, none],
    [
      "drops the tokens at a sign-out with the unsettled mark set",
      unsettled,
      signOut,
      none,
    ],
    [
      "drops the tokens at a sign-out during a refresh",
      refreshing,
      signOut,
      none,
    ],
  ])("%s", (...[, state, event, next]) => {
    expect(transition(state, event)).toEqual(Option.some(next));
  });

  it.each<[string, TokensState, Event]>([
    ["a restored session while signed in", valid, restored],
    ["the tokens of a sign-in while signed in", valid, signedIn],
    ["the tokens of a sign-in during a refresh", refreshing, signedIn],
    ["an expiry with no access token", expired, expires],
    ["an expiry while signed out", none, expires],
    ["a second refresh while one is sent", refreshing, sent],
    ["a refresh of a valid access token", valid, sent],
    ["a refresh while signed out", none, sent],
    ["a refresh answer with no refresh sent", expired, answered],
    ["a refresh answer while signed out", none, answered],
    ["a lost answer with no refresh sent", unsettled, noAnswer],
    ["a refused refresh with no refresh sent", expired, refused],
    ["a refused access token with no access token", expired, unauthorized],
    ["a refused access token during a refresh", forced, unauthorized],
    ["a refused access token while signed out", none, unauthorized],
    ["a read answer while signed out", none, meAnswered],
    ["the end of a session while signed out", none, ended],
    ["a sign-out while signed out", none, signOut],
    ["a second resend while one is sent", resending, sent],
  ])("leaves the state as it is for %s", (...[, state, event]) => {
    expect(transition(state, event)).toEqual(Option.none());
  });
});

const names: TraceNames<Event> = {
  variable: "accA",
  events: {
    SessionRestored: () => restored,
    YouSignInAgain: () => signedIn,
    AccessTokenAExpires: () => expires,
    YouCheckAgain: () => sent,
    TokenAnswered: (values) => (values["accA"] === "none" ? ended : answered),
    TokenAnswerLost: () => noAnswer,
    NoAnswer: () => noAnswer,
    YouSignOut: () => signOut,
  },
  states: { none: "None", valid: "Valid", expired: "Expired" },
};

const shownOf = (state: TokensState) => ({
  accA: state._tag,
  pc: state._tag === "Expired" ? state.renewal : "idle",
  unsettled: state._tag === "Expired" && state.mark._tag === "Unsettled",
});

const replayed = (trace: readonly TraceStep[], from: TokensState) => {
  const steps = fromTrace(trace, names);
  return {
    expected: steps.map(({ state }, index) => ({
      accA: state,
      pc: trace[index]?.values["pc"] === "refresh" ? "refresh" : "idle",
      unsettled: trace[index]?.values["unsettled"] === "TRUE",
    })),
    shown: replay(
      TokensMachine,
      steps.map(({ event }) => event),
      from,
    )
      .slice(1)
      .map(shownOf),
  };
};

describe("the token session replays the paths of the Tokens model", () => {
  it("starts with no session", () => {
    expect(TokensMachine.initial).toEqual(none);
  });

  it("chart-tk: drops the tokens at a sign-out and holds new ones at the next sign-in", () => {
    const { expected, shown } = replayed(
      [
        {
          action: "YouSignOut",
          values: { accA: "none", pc: "idle", unsettled: "FALSE" },
        },
        {
          action: "YouSignInAgain",
          values: { accA: "valid", pc: "me", unsettled: "FALSE" },
        },
      ],
      valid,
    );
    expect(shown).toEqual(expected);
  });

  it("chart-tk: refreshes an expired access token and drops the session when the refresh answers invalid_grant", () => {
    const { expected, shown } = replayed(
      [
        {
          action: "AccessTokenAExpires",
          values: { accA: "expired", pc: "idle", unsettled: "FALSE" },
        },
        {
          action: "YouCheckAgain",
          values: { accA: "expired", pc: "refresh", unsettled: "FALSE" },
        },
        {
          action: "TokenAnswered",
          values: { accA: "none", pc: "idle", unsettled: "FALSE" },
        },
      ],
      valid,
    );
    expect(shown).toEqual(expected);
  });

  it("refreshes a restored session and holds the new access token", () => {
    const { expected, shown } = replayed(
      [
        {
          action: "SessionRestored",
          values: { accA: "expired", pc: "idle", unsettled: "FALSE" },
        },
        {
          action: "YouCheckAgain",
          values: { accA: "expired", pc: "refresh", unsettled: "FALSE" },
        },
        {
          action: "TokenAnswered",
          values: { accA: "valid", pc: "me", unsettled: "FALSE" },
        },
      ],
      none,
    );
    expect(shown).toEqual(expected);
  });

  it("Tokens-design: sets the unsettled mark when the refresh answer is lost or no answer comes", () => {
    for (const lost of ["TokenAnswerLost", "NoAnswer"]) {
      const { expected, shown } = replayed(
        [
          {
            action: "AccessTokenAExpires",
            values: { accA: "expired", pc: "idle", unsettled: "FALSE" },
          },
          {
            action: "YouCheckAgain",
            values: { accA: "expired", pc: "refresh", unsettled: "FALSE" },
          },
          {
            action: lost,
            values: { accA: "expired", pc: "idle", unsettled: "TRUE" },
          },
          {
            action: "YouSignOut",
            values: { accA: "none", pc: "idle", unsettled: "FALSE" },
          },
        ],
        valid,
      );
      expect(shown).toEqual(expected);
    }
  });
});

const SESSIONS: Readonly<Record<string, string>> = {
  none: "None",
  valid: "Valid",
  expired: "Expired",
};

const forcedNames: TraceNames<Event> = {
  variable: "session",
  events: {
    MeAnswered: (values) =>
      values["pc"] === "refresh" || values["accA"] === "none"
        ? unauthorized
        : meAnswered,
    TokenAnswered: (values) => (values["accA"] === "none" ? ended : answered),
  },
  states: { None: "None", Valid: "Valid", Expired: "Expired" },
};

const sessionOf = (values: Readonly<Record<string, string>>) =>
  values["pc"] === "refresh"
    ? "Expired"
    : (SESSIONS[values["accA"] ?? ""] ?? "");

const readOf = (state: TokensState) =>
  state._tag === "None" ? "none" : state.meRead;

const replayedForced = (trace: readonly TraceStep[]) => {
  const steps = fromTrace(
    trace.map(({ action, values }) => ({
      action,
      values: { ...values, session: sessionOf(values) },
    })),
    forcedNames,
  );
  const states = replay(
    TokensMachine,
    steps.map(({ event }) => event),
    valid,
  ).slice(1);
  return {
    expected: steps.map(({ state }, index) => ({
      session: state,
      read:
        state === "None"
          ? "none"
          : trace[index]?.values["forced"] === "TRUE"
            ? "me2"
            : "me",
    })),
    shown: states.map((state) => ({
      session: state._tag,
      read: readOf(state),
    })),
  };
};

describe("the token session replays the 401 paths of the Tokens model", () => {
  it("Tokens-neg-single401: a stray 401 sends one forced refresh and the second read keeps the session", () => {
    const { expected, shown } = replayedForced([
      {
        action: "MeAnswered",
        values: {
          accA: "valid",
          pc: "refresh",
          forced: "TRUE",
          row: "loading",
        },
      },
      {
        action: "TokenAnswered",
        values: { accA: "valid", pc: "me2", forced: "TRUE", row: "loading" },
      },
      {
        action: "MeAnswered",
        values: { accA: "valid", pc: "idle", forced: "FALSE", row: "read" },
      },
    ]);
    expect(shown).toEqual(expected);
    expect(shown[0]?.session).not.toBe("None");
  });

  it("Tokens-neg-asis401: a 401 after the cloud ended the vault starts one forced refresh, which ends the session", () => {
    const { expected, shown } = replayedForced([
      {
        action: "MeAnswered",
        values: {
          accA: "valid",
          pc: "refresh",
          forced: "TRUE",
          row: "loading",
        },
      },
      {
        action: "TokenAnswered",
        values: { accA: "none", pc: "idle", forced: "FALSE", row: "out" },
      },
    ]);
    expect(shown).toEqual(expected);
    expect(shown[0]).not.toEqual({ session: "Valid", read: "me" });
  });

  it("Tokens-neg-causesText: the forced refresh after Sign out all vaults ends the session", () => {
    const { expected, shown } = replayedForced([
      {
        action: "MeAnswered",
        values: {
          accA: "valid",
          pc: "refresh",
          forced: "TRUE",
          row: "loading",
        },
      },
      {
        action: "TokenAnswered",
        values: { accA: "none", pc: "idle", forced: "FALSE", row: "out" },
      },
    ]);
    expect(shown).toEqual(expected);
  });

  it("Tokens-design: a second 401 after the forced refresh drops the session", () => {
    const { expected, shown } = replayedForced([
      {
        action: "MeAnswered",
        values: {
          accA: "valid",
          pc: "refresh",
          forced: "TRUE",
          row: "loading",
        },
      },
      {
        action: "TokenAnswered",
        values: { accA: "valid", pc: "me2", forced: "TRUE", row: "loading" },
      },
      {
        action: "MeAnswered",
        values: { accA: "none", pc: "idle", forced: "FALSE", row: "out" },
      },
    ]);
    expect(shown).toEqual(expected);
  });
});

const step = (
  action: string,
  [accA, pc]: readonly [string, string],
  { unsettled = false }: { readonly unsettled?: boolean } = {},
): TraceStep => ({
  action,
  values: { accA, pc, unsettled: unsettled ? "TRUE" : "FALSE" },
});

const LOST_ANSWER: readonly TraceStep[] = [
  step("AccessTokenAExpires", ["expired", "idle"]),
  step("YouCheckAgain", ["expired", "refresh"]),
  step("TokenAnswerLost", ["expired", "idle"], { unsettled: true }),
];

const afterSteps = (trace: readonly TraceStep[]) =>
  replay(
    TokensMachine,
    fromTrace(trace, names).map(({ event }) => event),
    valid,
  ).at(-1) ?? valid;

describe("the token session replays the lost refresh answers of the Tokens model", () => {
  it("Tokens-design: sends the same refresh token again at the next read after a lost answer and holds the new access token", () => {
    const { expected, shown } = replayed(
      [
        ...LOST_ANSWER,
        step("YouCheckAgain", ["expired", "refresh"], { unsettled: true }),
        step("TokenAnswered", ["valid", "me"]),
      ],
      valid,
    );
    expect(shown).toEqual(expected);
  });

  it("Tokens-design: keeps the tokens and the mark when the resend gets no answer either, and holds the answer of the next resend", () => {
    const { expected, shown } = replayed(
      [
        ...LOST_ANSWER,
        step("YouCheckAgain", ["expired", "refresh"], { unsettled: true }),
        step("NoAnswer", ["expired", "idle"], { unsettled: true }),
        step("YouCheckAgain", ["expired", "refresh"], { unsettled: true }),
        step("TokenAnswered", ["valid", "me"]),
      ],
      valid,
    );
    expect(shown).toEqual(expected);
  });

  it("Tokens-neg-resendRefusedKeeps: invalid_grant to a resend ends the session, where the control keeps the refused token, and no refresh follows", () => {
    const trace = [
      ...LOST_ANSWER,
      step("YouCheckAgain", ["expired", "refresh"], { unsettled: true }),
      step("TokenAnswered", ["none", "idle"]),
    ];
    const { expected, shown } = replayed(trace, valid);

    expect(shown).toEqual(expected);
    expect(transition(afterSteps(trace), sent)).toEqual(Option.none());
  });
});
