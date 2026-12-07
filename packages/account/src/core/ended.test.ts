import { Option } from "effect";
import { describe, expect, it } from "vitest";

import type { TraceNames } from "@zotlit/plugin-kernel/worker/machine/replay.ts";
import {
  fromTrace,
  replay,
} from "@zotlit/plugin-kernel/worker/machine/replay.ts";

import type { EndedEvent as Event } from "./ended.ts";
import {
  EndedEvent,
  EndedMachine,
  EndedState,
  endOf,
  transition,
} from "./ended.ts";

const used = EndedEvent.ACallback({ attempt: "first", end: "used" });
const expired = EndedEvent.ACallback({ attempt: "second", end: "expired" });

describe("the attempts that a callback ended", () => {
  it("knows no attempt at the start", () => {
    expect(EndedMachine.initial).toEqual(EndedState.Unknown());
    expect(endOf(EndedMachine.initial, "first")).toEqual(Option.none());
  });

  it("knows an attempt whose callback was used", () => {
    expect(transition(EndedState.Unknown(), used)).toEqual(
      Option.some(EndedState.Known({ ended: new Map([["first", "used"]]) })),
    );
  });

  it("keeps the attempts that it knows beside the next one", () => {
    const known =
      replay(EndedMachine, [used, expired]).at(-1) ?? EndedMachine.initial;
    expect(endOf(known, "first")).toEqual(Option.some("used"));
    expect(endOf(known, "second")).toEqual(Option.some("expired"));
    expect(endOf(known, "third")).toEqual(Option.none());
  });

  it("Authorize-K1: knows the attempt after the exchange of its callback", () => {
    const names: TraceNames<Event> = {
      variable: "endedKnown",
      events: { ACallback: () => used },
      states: { FALSE: "Unknown", TRUE: "Known" },
    };
    const steps = fromTrace(
      [{ action: "ACallback", values: { endedKnown: "TRUE" } }],
      names,
    );
    expect(
      replay(
        EndedMachine,
        steps.map(({ event }) => event),
      )
        .slice(1)
        .map(({ _tag }) => _tag),
    ).toEqual(steps.map(({ state }) => state));
  });
});
