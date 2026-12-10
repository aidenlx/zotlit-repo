import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const socketBoundary = vi.hoisted(() => ({
  calls: 0,
  answer: (_code: string): Promise<string> =>
    Promise.resolve('=> {"value":[]}'),
}));
vi.mock("node:net", () => ({
  createConnection() {
    const socket = new EventEmitter();
    Object.assign(socket, {
      setNoDelay() {},
      destroy(error: Error) {
        socket.emit("error", error);
      },
      write(request: string) {
        socketBoundary.calls++;
        const { argv } = JSON.parse(request) as { argv: string[] };
        const code = argv.find((arg) => arg.startsWith("code="))!.slice(5);
        void socketBoundary.answer(code).then((reply) => {
          socket.emit("data", Buffer.from(reply));
          socket.emit("end");
        });
      },
    });
    queueMicrotask(() => socket.emit("connect"));
    return socket;
  },
}));

import type * as ObsidianCli from "./obsidian-cli.ts";
import type * as RunVaultGuard from "./run-vault-guard.ts";

let obRun: typeof ObsidianCli.obRun;
let obRunUntil: typeof ObsidianCli.obRunUntil;
let createRunVaultGuard: typeof RunVaultGuard.createRunVaultGuard;
beforeEach(async () => {
  vi.resetModules();
  ({ obRun, obRunUntil } = await import("./obsidian-cli.ts"));
  ({ createRunVaultGuard } = await import("./run-vault-guard.ts"));
});

const FILE = "/suite/query-view.e2e.ts";

const vault = {
  files: {} as Record<string, number>,
  standing: [] as string[],
  deleted: [] as string[],
  foundAtRestore: [] as Record<string, number>[],
};
const live = (code: string): Promise<string> => {
  const reply = (value: unknown) =>
    Promise.resolve(`=> ${JSON.stringify({ value })}`);
  const restore = /\{\\"tabs\\":.*?\\"keepFiles\\":\w+\}/.exec(code)?.[0];
  if (restore) {
    const { files } = JSON.parse(restore.replaceAll('\\"', '"')) as {
      files: Record<string, number>;
    };
    vault.foundAtRestore.push(files);
    return reply({ deleted: vault.deleted, standing: vault.standing });
  }
  if (code.includes("getFiles")) return reply({ tabs: [], files: vault.files });
  return reply([]);
};
const dead = (): Promise<string> => new Promise<string>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  socketBoundary.calls = 0;
  socketBoundary.answer = live;
  Object.assign(vault, {
    files: {},
    standing: [],
    deleted: [],
    foundAtRestore: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function caseContext(
  filepath: string,
  fullName: string,
  errors?: unknown[],
): Parameters<ReturnType<typeof createRunVaultGuard>["after"]>[0] {
  return {
    task: {
      id: fullName,
      fullName,
      file: { filepath },
      result: errors ? { state: "fail", errors } : { state: "pass" },
    },
  };
}

async function disposalSuppressed(): Promise<unknown> {
  try {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => {
      throw new Error("layout restore got no answer");
    });
    throw new Error("Filter popover did not open");
  } catch (error) {
    return error;
  }
}

async function settled(hook: Promise<void>): Promise<unknown> {
  const outcome = hook.then(
    () => undefined,
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(60_000);
  return outcome;
}

it("fails the remaining cases of the file at once, naming the first failed case and its inner errors", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  const file = FILE;
  socketBoundary.answer = dead;
  const first = await settled(
    guard.after(
      caseContext(file, "Query View > draws past the edge in the popout", [
        await disposalSuppressed(),
      ]),
    ),
  );
  expect(String(first)).toContain("run vault stopped answering");
  expect(String(first)).toContain("Filter popover did not open");
  expect(String(first)).toContain("layout restore got no answer");

  const callsAfterBreak = socketBoundary.calls;
  const later = caseContext(file, "Query View > the next case");
  await expect(guard.before(later)).rejects.toThrow(
    /"Query View > draws past the edge in the popout"[\s\S]*Filter popover did not open[\s\S]*layout restore got no answer/,
  );
  await guard.after(later);
  expect(socketBoundary.calls).toBe(callsAfterBreak);
});

it("names the leftovers check when it is the only failure of the case", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  const file = FILE;
  socketBoundary.answer = dead;
  expect(
    String(await settled(guard.after(caseContext(file, "passing case")))),
  ).toContain("run vault stopped answering");
  await expect(guard.before(caseContext(file, "next case"))).rejects.toThrow(
    /"passing case"[\s\S]*did not answer/,
  );
});

it("still runs the cases of another file", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  socketBoundary.answer = dead;
  await settled(guard.after(caseContext(FILE, "breaks", [new Error("x")])));
  socketBoundary.answer = live;
  const other = caseContext("/suite/b.e2e.ts", "runs");
  await expect(guard.before(other)).resolves.toBeUndefined();
  const calls = socketBoundary.calls;
  await guard.after(other);
  expect(socketBoundary.calls).toBeGreaterThan(calls);
});

it("keeps a case's own failure when the vault still answers", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  const file = FILE;
  await guard.after(caseContext(file, "fails", [new Error("assertion")]));
  await expect(
    guard.before(caseContext(file, "next case")),
  ).resolves.toBeUndefined();
});

it("reports a stalled leftovers check without failing the file when the vault answers again", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  const file = FILE;
  let stalls = 1;
  socketBoundary.answer = (code) => (stalls-- > 0 ? dead() : live(code));
  const outcome = await settled(guard.after(caseContext(file, "stalls once")));
  expect(outcome).toMatchObject({
    message: expect.stringContaining(
      "The leftovers check or the restore did not finish",
    ) as string,
    cause: { name: "ObsidianUnreachableError" },
  });
  expect(String(outcome)).not.toContain("run vault stopped answering");
  await expect(
    guard.before(caseContext(file, "next case")),
  ).resolves.toBeUndefined();
});

it("asks a vault without a leftovers check and a restore only after a failed case", async () => {
  const guard = createRunVaultGuard(() => "run-vault", {
    leftovers: false,
    restore: "nothing",
  });
  const file = FILE;
  socketBoundary.answer = dead;
  await guard.after(caseContext(file, "passes"));
  expect(socketBoundary.calls).toBe(0);
  expect(
    String(
      await settled(
        guard.after(caseContext(file, "fails", [new Error("step failed")])),
      ),
    ),
  ).toContain("run vault stopped answering");
  await expect(guard.before(caseContext(file, "next step"))).rejects.toThrow(
    /"fails"[\s\S]*step failed/,
  );
});

it("names the tabs and files that it could not take back", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  const context = caseContext(FILE, "leaves a tab and a file");
  await guard.before(context);
  vault.standing = ["tab: graph", "file: Left.md"];
  await expect(guard.after(context)).rejects.toThrow(
    /not taken back: tab: graph[\s\S]*not taken back: file: Left\.md/,
  );
});

it("takes back a deleted file that a late write brings back before the next case", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  vault.files = { "Fixture.md": 1 };
  const first = caseContext(FILE, "leaves a file");
  await guard.before(first);
  vault.deleted = ["Late.md"];
  await guard.after(first);
  vault.files = { "Fixture.md": 1, "Late.md": 2 };
  vault.foundAtRestore = [];
  await guard.before(caseContext(FILE, "next case"));
  expect(vault.foundAtRestore).toEqual([{ "Fixture.md": 1 }]);
});

it("takes nothing back when it could not read the vault before the case", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  const first = caseContext(FILE, "first case");
  await guard.before(first);
  await guard.after(first);
  vault.foundAtRestore = [];
  socketBoundary.answer = dead;
  const second = caseContext(FILE, "second case", [new Error("no state")]);
  expect(String(await settled(guard.before(second)))).toContain(
    "did not answer",
  );
  socketBoundary.answer = live;
  await guard.after(second);
  expect(vault.foundAtRestore).toEqual([]);
});

it("restores the vault and reports both when a dialog does not close", async () => {
  const guard = createRunVaultGuard(() => "run-vault");
  const context = caseContext(FILE, "leaves a dialog and a file");
  await guard.before(context);
  vault.standing = ["file: Left.md"];
  socketBoundary.answer = (code) =>
    code.includes(".modal-container")
      ? Promise.resolve(
          '=> __zotlitEvalError__{"message":"Timed out: menus and dialogs close"}',
        )
      : live(code);
  await expect(guard.after(context)).rejects.toThrow(
    /Timed out: menus and dialogs close[\s\S]*not taken back: file: Left\.md/,
  );
  expect(vault.foundAtRestore).toHaveLength(1);
});

it("refuses at once a hook's call to the stopped vault from the same file", async () => {
  const guard = createRunVaultGuard(() => "hook-vault");
  const thisFile = expect.getState().testPath!;
  socketBoundary.answer = dead;
  await settled(
    guard.after(caseContext(thisFile, "breaks", [new Error("popout lost")])),
  );
  socketBoundary.answer = live;
  const calls = socketBoundary.calls;
  await expect(obRun("hook-vault", () => true)).rejects.toThrow(
    /Not run[\s\S]*"breaks"[\s\S]*popout lost/,
  );
  await expect(
    obRunUntil("hook-vault", () => true, undefined, { what: "ready" }),
  ).rejects.toThrow(/Not run/);
  expect(socketBoundary.calls).toBe(calls);
  await expect(obRun("other-vault", () => true)).resolves.toEqual([]);
});
