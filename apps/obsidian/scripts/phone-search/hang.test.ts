import { describe, expect, it } from "vitest";

import { watched } from "./hang.ts";
import type { EvalAnswer, PhoneTransport } from "./transport.ts";

const NO_ANSWER = {
  status: 2,
  stdout: "NO ANSWER: the inspector did not reply",
};
const NO_PAGE = {
  status: 2,
  stdout: "NO PAGE: Obsidian is not open on the device",
};
const STILL_RUNNING = {
  status: 2,
  stdout: "TIMEOUT after 20 s: the expression is still running in the page",
};
const ANSWER = { status: 0, stdout: "started" };

function phone(answers: readonly EvalAnswer[], stepMs: number) {
  let clock = 0;
  const calls: string[] = [];
  const transport: PhoneTransport = {
    memory: "WebContent",
    host: async () => "127.0.0.1",
    evaluate: async () => {
      clock += stepMs;
      calls.push("evaluate");
      return answers[
        Math.min(
          calls.filter((c) => c === "evaluate").length - 1,
          answers.length - 1,
        )
      ]!;
    },
    relaunch: async () => {
      calls.push("relaunch");
    },
    monitor: () => ({ stop: () => undefined }),
    samples: () => [],
    close: async () => undefined,
  };
  const gaps: unknown[] = [];
  const hangs: unknown[] = [];
  const guarded = watched(transport, {
    now: () => clock,
    phase: () => "read at 1030 items",
    gap: (gap) => gaps.push(gap),
    hang: async (gap) => {
      hangs.push(gap);
    },
  });
  return { guarded, calls, gaps, hangs };
}

describe("the hang guard of the phone pass", () => {
  it("stops the pass after two minutes with no answer, records once, and relaunches no more", async () => {
    const { guarded, calls, hangs } = phone([NO_ANSWER, NO_PAGE], 30_000);
    for (let call = 0; call < 3; call++)
      await expect(guarded.evaluate("poll.js", 20)).resolves.toMatchObject({
        status: 2,
      });
    await expect(guarded.evaluate("poll.js", 20)).rejects.toThrow(
      /no answer for 120 s/,
    );
    expect(hangs).toEqual([
      { from: 0, ms: 120_000, phase: "read at 1030 items" },
    ]);
    await expect(guarded.relaunch()).rejects.toThrow(/no answer/);
    await expect(guarded.evaluate("unstage.js", 60)).rejects.toThrow(
      /no answer/,
    );
    expect(calls).toEqual(["evaluate", "evaluate", "evaluate", "evaluate"]);
    expect(hangs).toHaveLength(1);
  });

  it("reports a shorter silence when the page answers again", async () => {
    const { guarded, gaps, hangs } = phone(
      [NO_ANSWER, NO_ANSWER, ANSWER],
      30_000,
    );
    for (let call = 0; call < 3; call++) await guarded.evaluate("poll.js", 20);
    await guarded.relaunch();
    expect(gaps).toEqual([
      { from: 0, ms: 90_000, phase: "read at 1030 items" },
    ]);
    expect(hangs).toEqual([]);
  });

  it("counts an expression that is still running as an answer of the page", async () => {
    const { guarded, gaps, hangs } = phone([STILL_RUNNING], 60_000);
    for (let call = 0; call < 5; call++)
      await expect(guarded.evaluate("pass.js", 1800)).resolves.toMatchObject({
        status: 2,
      });
    expect(gaps).toEqual([]);
    expect(hangs).toEqual([]);
  });
});
