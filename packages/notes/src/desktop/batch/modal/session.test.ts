import type {
  BatchFailure,
  BatchRunControls,
} from "#obsidian/batch/batch-run.ts";
import { Deferred } from "effect";
import { expect, it, vi } from "vitest";

import type { BatchSessionOptions } from "./session.ts";
import { BatchSession } from "./session.ts";
import type { BatchRunResult } from "./types.ts";

const RESULT: BatchRunResult = {
  created: 1,
  updated: 0,
  skipped: 0,
  failed: 0,
  cancelled: true,
};

function sessionOver(options: Partial<BatchSessionOptions>) {
  return new BatchSession({
    text: {
      runSummary: (result, state) => JSON.stringify({ result, state }),
    },
    onClassify: () => Promise.reject(new Error("Not used")),
    onRun: async () => RESULT,
    ...options,
  });
}

function heldRun() {
  const finished = Promise.withResolvers<BatchRunResult>();
  let controls: BatchRunControls | undefined;
  const session = sessionOver({
    onRun: (given) => {
      controls = given;
      return finished.promise;
    },
  });
  return {
    session,
    finished,
    settle: (event: Parameters<BatchRunControls["onItemSettled"]>[0]) =>
      controls!.onItemSettled(event),
    isStopRequested: () => Deferred.isDoneUnsafe(controls!.stop),
  };
}

it("blocks the run while a Profile choice is pending, also when the choice fails", async () => {
  const session = sessionOver({});
  expect(session.canRun).toBe(true);
  const chosen = Promise.withResolvers<void>();
  const choice = session.choose({ choose: () => chosen.promise });
  expect(session.canRun).toBe(false);
  chosen.reject(new Error("The previews failed"));
  await expect(choice).rejects.toThrow("The previews failed");
  expect(session.canRun).toBe(true);
});

it.each([
  ["cancel", "finished"],
  ["dismiss", "dismissed"],
] as const)(
  "requests the run's stop on %s and still gives its summary",
  async (how, kind) => {
    const { session, finished, isStopRequested } = heldRun();
    const run = session.run(() => {});
    expect(isStopRequested()).toBe(false);

    if (how === "cancel") session.stop();
    else session.dismiss();
    expect(isStopRequested()).toBe(true);

    finished.resolve(RESULT);
    expect(await run).toEqual({
      kind,
      summary: JSON.stringify({
        result: RESULT,
        state: { cancelled: true, aborted: how === "dismiss" },
      }),
    });
  },
);

it("collects the status of each row and the failures of a run", async () => {
  const { session, finished, settle } = heldRun();
  const failure: BatchFailure = { label: "Paper 2", message: "No file" };
  const onSettled = vi.fn();
  const run = session.run(onSettled);
  settle({ id: 1, status: "done" });
  settle({ id: 2, status: "failed", failure });
  finished.resolve(RESULT);
  await run;
  expect([...session.finalStatus]).toEqual([
    [1, "done"],
    [2, "failed"],
  ]);
  expect(session.failures).toEqual([failure]);
  expect(onSettled.mock.calls).toEqual([
    [1, "done", undefined],
    [2, "failed", failure],
  ]);
});

it("gives the error of a run that failed", async () => {
  const error = new Error("The database is locked");
  const session = sessionOver({
    onRun: async () => {
      throw error;
    },
  });
  expect(await session.run(() => {})).toEqual({ kind: "failed", error });
});

it("aborts the classification of a dismissed batch", async () => {
  const session = sessionOver({
    onClassify: ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason as Error)),
      ),
  });
  const classified = session.classify({ onReading() {}, onProgress() {} });
  session.dismiss();
  await expect(classified).rejects.toMatchObject({ name: "AbortError" });
  expect(session.canRun).toBe(false);
});
