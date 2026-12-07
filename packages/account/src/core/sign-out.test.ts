import { Effect, Option, Redacted } from "effect";
import { describe, expect, it } from "vitest";

import type {
  TraceNames,
  TraceStep,
} from "@zotlit/plugin-kernel/worker/machine/replay.ts";
import {
  fromTrace,
  replay,
} from "@zotlit/plugin-kernel/worker/machine/replay.ts";

import { sessionText, storedSession } from "./session-record.ts";
import type { SheetEvent as PageEvent } from "./sheet.ts";
import {
  SheetEvent,
  SheetMachine,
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
  mark: Mark.Unsettled({ firstSentAt: 1_000, window: "inside" }),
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
      "queues no revocation for a sign-out with the mark set after a done one",
      done,
      unsettled,
      none,
    ],
    [
      "keeps the wait of an earlier revocation for a sign-out with the mark set, which queues no revocation of its own",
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
    ["a settled revocation with nothing queued", none, answered],
    ["a second settled revocation", done, answered],
    ["a queue found at the start while one waits", queued, restored],
    ["a queue found at the start after a done one", done, restored],
  ])("leaves the state as it is for %s", (...[, state, event]) => {
    expect(transition(state, event)).toEqual(Option.none());
  });
});

const vault: TraceNames<Event> = {
  variable: "rq",
  events: {
    YouSignOutInObsidian: (values) =>
      values["unsettledA"] === "TRUE" ? unsettled : settled,
    RefreshRevokeAnswered: () => answered,
    RevocationsRestored: () => restored,
  },
  states: { none: "None", queued: "Queued", done: "Done" },
};

const replayedVault = (trace: readonly TraceStep[]) => {
  const steps = fromTrace(trace, vault);
  return {
    expected: steps.map(({ state }) => state),
    shown: replay(
      SignOutMachine,
      steps.map(({ event }) => event),
    )
      .slice(1)
      .map(({ _tag }) => _tag),
  };
};

describe("the sign-out of the vault replays the paths of the SignOut model", () => {
  it("starts with no revocation queued", () => {
    expect(SignOutMachine.initial).toEqual(none);
  });

  it("chart-so-desktop: queues the revocation at the sign-out and ends the wait when it answers", () => {
    const { expected, shown } = replayedVault([
      {
        action: "YouSignOutInObsidian",
        values: { rq: "queued", unsettledA: "FALSE" },
      },
      {
        action: "RefreshRevokeAnswered",
        values: { rq: "done", unsettledA: "FALSE" },
      },
    ]);
    expect(shown).toEqual(expected);
  });

  it("SignOut-desktop: queues no revocation after a refresh answer was lost", () => {
    const { expected, shown } = replayedVault([
      {
        action: "YouSignOutInObsidian",
        values: { rq: "none", unsettledA: "TRUE" },
      },
    ]);
    expect(shown).toEqual(expected);
  });

  it("F18: holds the queue that the start finds and ends the wait when it answers", () => {
    const { expected, shown } = replayedVault([
      {
        action: "RevocationsRestored",
        values: { rq: "queued", unsettledA: "FALSE" },
      },
      {
        action: "RefreshRevokeAnswered",
        values: { rq: "done", unsettledA: "FALSE" },
      },
    ]);
    expect(shown).toEqual(expected);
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
      Mark.Unsettled({
        firstSentAt: unsettledAt.firstSentAt,
        window: "inside",
      }),
  });
  const restarted = replay(TokensMachine, [
    TokensEvent.SessionRestored({ config: CONFIG, mark }),
  ]).at(-1);
  return markOf(restarted ?? TokensMachine.initial);
};

describe("a sign-out after a lost refresh answer replays the SignOut model (D5)", () => {
  it.each(["SignOut-neg-memoryMark-desktop", "SignOut-neg-memoryMark-mobile"])(
    "%s: the mark survives a restart in the session record, so the sign-out queues no revocation",
    () => {
      const control = [
        {
          action: "RefreshAnswerLost",
          values: { rq: "none", unsettledA: "TRUE" },
        },
        {
          action: "ObsidianRestarts",
          values: { rq: "none", unsettledA: "FALSE" },
        },
        {
          action: "YouSignOutInObsidian",
          values: { rq: "queued", unsettledA: "FALSE" },
        },
      ];
      const mark = restartedMark(1_000);
      const states = replay(SignOutMachine, [
        SignOutEvent.SignOutRequested({ mark }),
      ]).slice(1);

      expect(mark._tag).toBe("Unsettled");
      expect(states.map(({ _tag }) => _tag)).toEqual(["None"]);
      expect(states.map(({ _tag }) => _tag)).not.toEqual([
        vault.states[control[2]?.values.rq ?? ""],
      ]);
      expect(
        transition(states.at(-1) ?? none, SignOutEvent.RevocationSettled()),
      ).toEqual(Option.none());
    },
  );

  it("SignOut-neg-revokeUnsettled: the sign-out with the mark set queues no revocation", () => {
    const { expected, shown } = replayedVault([
      {
        action: "YouSignOutInObsidian",
        values: { rq: "none", unsettledA: "TRUE" },
      },
    ]);
    expect(shown).toEqual(expected);
    expect(shown).not.toEqual(["Queued"]);
  });

  it("SignOut-residual-unsettled: accepted: the sign-out with the mark set leaves the family that the lost answer rotated live on the cloud, with no revocation", () => {
    const { expected, shown } = replayedVault([
      {
        action: "YouSignOutInObsidian",
        values: { rq: "none", unsettledA: "TRUE" },
      },
    ]);
    expect(shown).toEqual(expected);
    expect(
      transition(SignOutState.None(), SignOutEvent.RevocationSettled()),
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
      "a close while no page is open",
      SheetState.Closed(),
      SheetEvent.PageClosed(SIGN_OUT),
    ],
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

const sheet: TraceNames<PageEvent> = {
  variable: "sheet",
  events: {
    YouSignOutInObsidian: () => SheetEvent.PageOpened(SIGN_OUT),
    TheSheetClosesItself: () => SheetEvent.PageClosed(SIGN_OUT),
    AndroidBack: () => SheetEvent.AndroidBack(),
  },
  states: {
    closed: "Closed",
    ask: "Open",
    busy: "Open",
    done: "Open",
    failed: "Open",
  },
};

describe("the browser page replays the paths of the SignOut model", () => {
  it("starts with no page open", () => {
    expect(SheetMachine.initial).toEqual(SheetState.Closed());
  });

  it("chart-so-mobile: Back closes the sign-out page, so the return after it finds no page to close", () => {
    const steps = fromTrace(
      [
        { action: "YouSignOutInObsidian", values: { sheet: "ask" } },
        { action: "AndroidBack", values: { sheet: "closed" } },
      ],
      sheet,
    );
    const states = replay(
      SheetMachine,
      steps.map(({ event }) => event),
    ).slice(1);
    expect(states.map(({ _tag }) => _tag)).toEqual(
      steps.map(({ state }) => state),
    );
    expect(
      pageTransition(
        states.at(-1) ?? SheetMachine.initial,
        SheetEvent.PageClosed(SIGN_OUT),
      ),
    ).toEqual(Option.none());
  });

  it("chart-so-mobile: holds the sign-out page until it closes after the return", () => {
    const steps = fromTrace(
      [
        { action: "YouSignOutInObsidian", values: { sheet: "ask" } },
        { action: "TheSheetClosesItself", values: { sheet: "closed" } },
      ],
      sheet,
    );
    expect(
      replay(
        SheetMachine,
        steps.map(({ event }) => event),
      )
        .slice(1)
        .map(({ _tag }) => _tag),
    ).toEqual(steps.map(({ state }) => state));
  });
});
