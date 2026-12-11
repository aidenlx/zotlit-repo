import { describe, expect, it } from "vitest";

import {
  noteShownAction,
  noteWaitingAction,
  settleNoteWaiting,
} from "./note-host-state.ts";

describe("a note Query View's start gate", () => {
  it("waits offscreen and shows after it starts, using the Item binding's latest value", () => {
    expect(noteShownAction(false, "waiting")).toBe("wait");
    expect(noteShownAction(false, "ready")).toBe("show");
  });

  it("starts for print even while it stands offscreen", () => {
    expect(noteShownAction(true, "waiting")).toBe("start-and-show");
  });
});

describe("a note Query View's waiting reservation", () => {
  it("waits for rows to draw after a ready run", () => {
    expect(noteWaitingAction({ phase: "ready", problems: [] })).toBe("draw");
  });

  it("finishes without rows after a failed run or a file problem", () => {
    expect(noteWaitingAction({ phase: "failed", problems: [] })).toBe("finish");
    expect(noteWaitingAction({ phase: "idle", problems: ["No view"] })).toBe(
      "finish",
    );
  });

  it("keeps waiting through loading", () => {
    expect(noteWaitingAction({ phase: "loading", problems: [] })).toBeNull();
  });

  it("finishes a ready reservation when drawing settles during unload", async () => {
    const drawing = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let finished = false;
    settleNoteWaiting(
      "draw",
      () => drawing.promise,
      () => {
        finished = true;
        finish.resolve();
      },
    );
    expect(finished).toBe(false);
    drawing.resolve();
    await finish.promise;
    expect(finished).toBe(true);
  });
});
