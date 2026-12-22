import { Effect, Option, Redacted } from "effect";
import { describe, expect, it } from "vitest";

import { replay } from "@zotlit/shared/machine/replay";

import { sessionText, storedSession } from "./session-record.ts";
import type { SheetEvent as PageEvent } from "./sheet.ts";
import {
  SheetEvent,
  SheetState,
  transition as pageTransition,
} from "./sheet.ts";
import type { SignOutEvent as Event } from "./sign-out.ts";
import {
  SignOutEvent,
  SignOutMachine,
  SignOutState,
  transition,
} from "./sign-out.ts";
import { Mark, markOf, TokensEvent, TokensMachine } from "./tokens.ts";

const none = SignOutState.None();
const queued = SignOutState.Queued();
const done = SignOutState.Done();

const settled = SignOutEvent.SignOutRequested({ mark: Mark.Settled() });
const unsettled = SignOutEvent.SignOutRequested({
  mark: Mark.Unsettled({ firstSentAt: 1_000 }),
});
const restored = SignOutEvent.RevocationsRestored();
const answered = SignOutEvent.RevocationSettled();

describe("the transitions of a sign-out in the vault", () => {
  it.each<[string, SignOutState, Event, SignOutState]>([
    ["queues the revocation of a settled refresh token", none, settled, queued],
    ["queues the revocation of the next sign-out", done, settled, queued],
    [
      "queues the revocation of a sign-out while an earlier one waits",
      queued,
      settled,
      queued,
    ],
    [
      "queues no revocation while the last refresh has no known outcome",
      none,
      unsettled,
      none,
    ],
    [
      "queues no revocation for a sign-out with the unsettled mark set after a done one",
      done,
      unsettled,
      none,
    ],
    [
      "keeps the wait of an earlier revocation for a sign-out with the unsettled mark set, which queues no revocation of its own",
      queued,
      unsettled,
      queued,
    ],
    ["holds the queue that the start finds", none, restored, queued],
    ["ends the wait when the revocation settles", queued, answered, done],
  ])("%s", (...[, state, event, next]) => {
    expect(transition(state, event)).toEqual(Option.some(next));
  });

  it.each<[string, SignOutState, Event]>([
    ["a second settled revocation", done, answered],
    ["a queue found at the start while one waits", queued, restored],
    ["a queue found at the start after a done one", done, restored],
  ])("leaves the state as it is for %s", (...[, state, event]) => {
    expect(transition(state, event)).toEqual(Option.none());
  });
});

const CONFIG = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};

const restartedMark = (firstSentAt: number) => {
  const text = Effect.runSync(
    sessionText({
      refreshToken: Redacted.make("refresh"),
      idToken: Option.none(),
      issuer: CONFIG.issuer,
      unsettled: Option.some({ firstSentAt }),
    }),
  );
  const stored = Option.getOrThrow(storedSession(text));
  const mark = Option.match(stored.unsettled, {
    onNone: () => Mark.Settled(),
    onSome: (unsettledAt) =>
      Mark.Unsettled({ firstSentAt: unsettledAt.firstSentAt }),
  });
  const restarted = replay(TokensMachine, [
    TokensEvent.SessionRestored({ config: CONFIG, mark }),
  ]).at(-1);
  return markOf(restarted ?? TokensMachine.initial);
};

describe("a sign-out after a lost refresh answer", () => {
  it("the unsettled mark survives a restart in the session record, so the sign-out queues no revocation", () => {
    const mark = restartedMark(1_000);
    const states = replay(SignOutMachine, [
      SignOutEvent.SignOutRequested({ mark }),
    ]).slice(1);

    expect(mark._tag).toBe("Unsettled");
    expect(states.map(({ _tag }) => _tag)).toEqual(["None"]);
    expect(
      transition(states.at(-1) ?? none, SignOutEvent.RevocationSettled()),
    ).toEqual(Option.none());
  });
});

const SIGN_OUT = { flow: "sign-out", state: "sign-out-1" } as const;
const SIGN_IN = { flow: "sign-in", state: "sign-in-1" } as const;
const CODE = { flow: "code", state: "sign-in-1" } as const;

describe("the transitions of the browser page", () => {
  it.each<[string, SheetState, PageEvent, SheetState]>([
    [
      "holds the page that a sign-out opens",
      SheetState.Closed(),
      SheetEvent.PageOpened(SIGN_OUT),
      SheetState.Open(SIGN_OUT),
    ],
    [
      "holds the page that a sign-in opens in place of a sign-out page",
      SheetState.Open(SIGN_OUT),
      SheetEvent.PageOpened(SIGN_IN),
      SheetState.Open(SIGN_IN),
    ],
    [
      "closes the page that its own flow ends",
      SheetState.Open(SIGN_OUT),
      SheetEvent.PageClosed(SIGN_OUT),
      SheetState.Closed(),
    ],
    [
      "forgets the page that the user closed with Back",
      SheetState.Open(SIGN_OUT),
      SheetEvent.AndroidBack(),
      SheetState.Closed(),
    ],
  ])("%s", (...[, state, event, next]) => {
    expect(pageTransition(state, event)).toEqual(Option.some(next));
  });

  it.each<[string, SheetState, PageEvent]>([
    [
      "a Back while no page is open",
      SheetState.Closed(),
      SheetEvent.AndroidBack(),
    ],
    [
      "a close by another flow with the same state",
      SheetState.Open(SIGN_IN),
      SheetEvent.PageClosed(CODE),
    ],
    [
      "a close of the same flow with another state",
      SheetState.Open(SIGN_OUT),
      SheetEvent.PageClosed({ flow: "sign-out", state: "sign-out-2" }),
    ],
  ])("leaves the page as it is for %s", (...[, state, event]) => {
    expect(pageTransition(state, event)).toEqual(Option.none());
  });
});
