import { Data, Option } from "effect";
import { describe, expect, it } from "vitest";

import type { Machine } from "./machine.ts";
import { Refused } from "./machine.ts";
import type { TraceNames } from "./replay.ts";
import { fromTrace, replay } from "./replay.ts";

type Door = Data.TaggedEnum<{
  Shut: object;
  Open: object;
  Locked: object;
}>;
const Door = Data.taggedEnum<Door>();

type Hand = Data.TaggedEnum<{
  YouOpen: object;
  YouClose: object;
  YouLock: object;
}>;
const Hand = Data.taggedEnum<Hand>();

const door: Machine<Door, Hand> = {
  name: "Door.door",
  initial: Door.Shut(),
  transition: (state, event) => {
    switch (event._tag) {
      case "YouOpen":
        return state._tag === "Shut" ? Option.some(Door.Open()) : Option.none();
      case "YouClose":
        return state._tag === "Open" ? Option.some(Door.Shut()) : Option.none();
      case "YouLock":
        return state._tag === "Shut"
          ? Option.some(Door.Locked())
          : Option.none();
    }
  },
};

const names: TraceNames<Hand> = {
  variable: "door",
  events: {
    YouOpen: () => Hand.YouOpen(),
    YouClose: () => Hand.YouClose(),
    YouLockTheDoor: () => Hand.YouLock(),
  },
  states: { shut: "Shut", open: "Open", locked: "Locked" },
  messages: {
    variable: "sign",
    keys: { none: "door_none", welcome: "door_welcome", closed: "door_closed" },
  },
};

describe("the replay of events", () => {
  it("returns the start state and the state after each event", () => {
    expect(
      replay(door, [Hand.YouOpen(), Hand.YouClose(), Hand.YouLock()]).map(
        (state) => state._tag,
      ),
    ).toEqual(["Shut", "Open", "Shut", "Locked"]);
  });

  it("starts from a given state", () => {
    expect(replay(door, [Hand.YouClose()], Door.Open())).toEqual([
      Door.Open(),
      Door.Shut(),
    ]);
  });

  it("fails at an event that the machine refuses, with that state and event", () => {
    expect(() => replay(door, [Hand.YouLock(), Hand.YouOpen()])).toThrow(
      Refused.make({ state: Door.Locked(), event: Hand.YouOpen() }),
    );
  });
});

describe("a trace turned into replay steps", () => {
  const trace = [
    { action: "YouOpen", values: { door: "open", sign: "welcome" } },
    { action: "YouClose", values: { door: "shut", sign: "closed" } },
    { action: "YouLockTheDoor", values: { door: "locked", sign: "none" } },
  ];

  it("maps each model action to its event and each model value to its state tag and message key", () => {
    expect(fromTrace(trace, names)).toEqual([
      {
        action: "YouOpen",
        event: Hand.YouOpen(),
        state: "Open",
        message: Option.some("door_welcome"),
      },
      {
        action: "YouClose",
        event: Hand.YouClose(),
        state: "Shut",
        message: Option.some("door_closed"),
      },
      {
        action: "YouLockTheDoor",
        event: Hand.YouLock(),
        state: "Locked",
        message: Option.some("door_none"),
      },
    ]);
  });

  it("gives the states of the trace when the machine replays its events", () => {
    const steps = fromTrace(trace, names);
    expect(
      replay(
        door,
        steps.map(({ event }) => event),
      )
        .slice(1)
        .map((state) => state._tag),
    ).toEqual(steps.map(({ state }) => state));
  });

  it("picks the event of a split model action by the values of its step", () => {
    const split: TraceNames<Hand> = {
      ...names,
      events: {
        YouTurnTheKey: (values) =>
          values["door"] === "locked" ? Hand.YouLock() : Hand.YouOpen(),
      },
    };
    expect(
      fromTrace(
        [
          { action: "YouTurnTheKey", values: { door: "open", sign: "none" } },
          { action: "YouTurnTheKey", values: { door: "locked", sign: "none" } },
        ],
        split,
      ).map(({ event }) => event),
    ).toEqual([Hand.YouOpen(), Hand.YouLock()]);
  });

  it("leaves out the message key when the name map has no messages", () => {
    const { messages: _, ...states } = names;
    expect(
      fromTrace(trace.slice(0, 1), states).map(({ message }) => message),
    ).toEqual([Option.none()]);
  });

  it("fails at a model action that the name map does not name", () => {
    expect(() =>
      fromTrace([{ action: "YouKnock", values: { door: "shut" } }], names),
    ).toThrow("The name map has no event for YouKnock");
  });

  it("fails at a model value that the name map does not name", () => {
    expect(() =>
      fromTrace([{ action: "YouOpen", values: { door: "ajar" } }], names),
    ).toThrow("The name map has no state for door = ajar");
  });

  it("fails at a step that lacks the value of the state variable", () => {
    expect(() =>
      fromTrace([{ action: "YouOpen", values: { lock: "open" } }], names),
    ).toThrow("The trace step has no value of door");
  });
});
