import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { watched } from "./hang.ts";
import { hangRecord } from "./ios.ts";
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

function phone(
  answers: readonly (EvalAnswer & { readonly ms?: number })[],
  stepMs: number,
) {
  let clock = 0;
  const calls: string[] = [];
  const files: string[] = [];
  const transport: PhoneTransport = {
    memory: "WebContent",
    host: async () => "127.0.0.1",
    evaluate: async (file) => {
      calls.push("evaluate");
      files.push(file);
      const { ms = stepMs, ...answer } =
        answers[Math.min(files.length - 1, answers.length - 1)]!;
      clock += ms;
      return answer;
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
    probe: "ping.js",
    phase: () => "read at 1030 items",
    gap: (gap) => gaps.push(gap),
    hang: async (gap) => {
      hangs.push(gap);
      return "/out/hang.md";
    },
  });
  return { guarded, calls, files, gaps, hangs };
}

describe("the hang guard of the phone pass", () => {
  it("stops the pass after two minutes with no answer, records once, and relaunches no more", async () => {
    const { guarded, calls, hangs } = phone([NO_ANSWER, NO_PAGE], 30_000);
    for (let call = 0; call < 3; call++)
      await expect(guarded.evaluate("poll.js", 20)).resolves.toMatchObject({
        status: 2,
      });
    await expect(guarded.evaluate("poll.js", 20)).rejects.toThrow(
      /no answer for 120 s.*Read \/out\/hang\.md, then force-quit Obsidian on the phone before the next pass$/,
    );
    expect(hangs).toEqual([
      { from: 0, ms: 120_000, phase: "read at 1030 items" },
    ]);
    await expect(guarded.relaunch()).rejects.toThrow(/Read \/out\/hang\.md/);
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

  it("counts each silence from the last answer of the page", async () => {
    const { guarded, gaps, hangs } = phone(
      [NO_ANSWER, NO_ANSWER, NO_ANSWER, ANSWER, NO_ANSWER, NO_ANSWER, ANSWER],
      30_000,
    );
    for (let call = 0; call < 7; call++) await guarded.evaluate("poll.js", 20);
    expect(gaps).toEqual([
      { from: 0, ms: 120_000, phase: "read at 1030 items" },
      { from: 120_000, ms: 90_000, phase: "read at 1030 items" },
    ]);
    expect(hangs).toEqual([]);
  });

  it("checks the page with short calls when a long call gets no answer, and goes on when the page answers", async () => {
    const { guarded, files, gaps, hangs } = phone(
      [{ ...NO_ANSWER, ms: 600_000 }, NO_ANSWER, ANSWER],
      30_000,
    );
    await expect(guarded.evaluate("pass.js", 1800)).resolves.toEqual(NO_ANSWER);
    expect(files).toEqual(["pass.js", "ping.js", "ping.js"]);
    expect(gaps).toEqual([
      { from: 600_000, ms: 60_000, phase: "read at 1030 items" },
    ]);
    expect(hangs).toEqual([]);
  });

  it("stops the pass when the page gives no answer for two minutes after a long call", async () => {
    const { guarded, calls, files, hangs } = phone(
      [{ ...NO_ANSWER, ms: 600_000 }, NO_ANSWER],
      30_000,
    );
    await expect(guarded.evaluate("pass.js", 1800)).rejects.toThrow(
      /no answer for 120 s/,
    );
    expect(hangs).toEqual([
      { from: 600_000, ms: 120_000, phase: "read at 1030 items" },
    ]);
    expect(files).toEqual(["pass.js", ...Array<string>(4).fill("ping.js")]);
    await expect(guarded.relaunch()).rejects.toThrow(/no answer/);
    expect(calls).not.toContain("relaunch");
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

/** A folder on PATH whose `uv` is Node with `script` preloaded: Windows starts an .exe, not a shell script. */
function fakeUv(dir: string, script: string): void {
  const preload = join(dir, "uv.mjs");
  writeFileSync(preload, script);
  copyFileSync(
    process.execPath,
    join(dir, process.platform === "win32" ? "uv.exe" : "uv"),
  );
  vi.stubEnv("NODE_OPTIONS", `--import=${pathToFileURL(preload).href}`);
  vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
}

describe("the record of a hang on the iPhone", () => {
  it("keeps a process list that is not JSON as text", async () => {
    using stack = new DisposableStack();
    const dir = mkdtempSync(join(tmpdir(), "zotlit-hang-record-"));
    stack.defer(() => rmSync(dir, { recursive: true, force: true }));
    stack.defer(() => vi.unstubAllEnvs());
    fakeUv(
      dir,
      `import { writeSync } from "node:fs";
      if (!process.argv.join(" ").includes("processes ps")) process.exit(1);
      writeSync(1, "ERROR: device lost\\n");
      process.exit(0);`,
    );
    const path = await hangRecord(dir, "no answer for 120 s");
    expect(path).toBe(join(dir, "hang.md"));
    const record = readFileSync(path, "utf8");
    expect(record).toContain("ERROR: device lost");
    expect(record).toContain("Screenshot: exited 1");
  });

  it("fails, and names uv, when uv is not on PATH", async () => {
    using stack = new DisposableStack();
    const dir = mkdtempSync(join(tmpdir(), "zotlit-hang-record-"));
    stack.defer(() => rmSync(dir, { recursive: true, force: true }));
    stack.defer(() => vi.unstubAllEnvs());
    vi.stubEnv("PATH", dir);
    await expect(hangRecord(dir, "no answer for 120 s")).rejects.toThrow(
      /spawn uv ENOENT.*Install uv/,
    );
  });
});
