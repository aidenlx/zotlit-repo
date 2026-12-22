import { Option, Redacted } from "effect";
import { describe, expect, it } from "vitest";

import type { TokensEvent as Event } from "./tokens.ts";
import { Mark, TokensEvent, TokensState, transition } from "./tokens.ts";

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
    ["an expiry with no access token", expired, expires],
    ["a second refresh while one is sent", refreshing, sent],
    ["a refresh of a valid access token", valid, sent],
    ["a refresh answer with no refresh sent", expired, answered],
    ["a lost answer with no refresh sent", unsettled, noAnswer],
    ["a refused refresh with no refresh sent", expired, refused],
    ["a refused access token with no access token", expired, unauthorized],
    ["a read answer while signed out", none, meAnswered],
    ["the end of a session while signed out", none, ended],
    ["a sign-out while signed out", none, signOut],
    ["the tokens of a sign-in during a refresh", refreshing, signedIn],
  ])("leaves the state as it is for %s", (...[, state, event]) => {
    expect(transition(state, event)).toEqual(Option.none());
  });
});
