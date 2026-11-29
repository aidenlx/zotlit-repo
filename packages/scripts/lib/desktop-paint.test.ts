import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DesktopState } from "./__fixtures__/desktop-states.ts";
import { DESKTOP_STATES } from "./__fixtures__/desktop-states.ts";
import type { PaintHost } from "./desktop-paint.ts";
import {
  DESKTOP_PAINT_ENV,
  holdDisplayAwake,
  paintAdmission,
  paintAfterFailure,
  paintVerdict,
  parseDisplays,
  parseLocked,
  readDesktopPaint,
} from "./desktop-paint.ts";
import {
  acquireDesktopSlot,
  DESKTOP_ADMISSION,
  DesktopCannotPaintError,
} from "./desktop-slot.ts";

const UID = 501;
const PID = 4242;
const REGISTRY = "<plist>IOConsoleUsers</plist>";

interface Command {
  command: string;
  args: string[];
  input?: string;
}

function fakeHost(
  initial: DesktopState,
  overrides: Partial<PaintHost> = {},
): {
  host: PaintHost;
  commands: Command[];
  assertion: { exitCode: number | null; kills: number };
  set: (state: DesktopState) => void;
} {
  let state = initial;
  const commands: Command[] = [];
  const assertion = { exitCode: null as number | null, kills: 0 };
  const outputs: Record<string, () => string> = {
    system_profiler: () => DESKTOP_STATES[state](UID).displays,
    ioreg: () => REGISTRY,
    plutil: () => DESKTOP_STATES[state](UID).sessions,
  };
  return {
    commands,
    assertion,
    set: (next) => {
      state = next;
    },
    host: {
      platform: "darwin",
      env: {},
      uid: UID,
      pid: PID,
      run: async (command, args, input) => {
        commands.push({
          command,
          args,
          ...(input === undefined ? {} : { input }),
        });
        return outputs[command]!();
      },
      spawn: (command, args) => {
        commands.push({ command, args });
        return {
          get exitCode() {
            return assertion.exitCode;
          },
          signalCode: null,
          kill: () => {
            assertion.kills += 1;
            return true;
          },
        };
      },
      ...overrides,
    },
  };
}

describe("the paint verdict", () => {
  it.each<[DesktopState, string | undefined]>([
    ["normal", undefined],
    [
      "lid closed",
      "no display is awake (Color LCD: asleep), and the screen is locked",
    ],
    ["display asleep", "no display is awake (Color LCD: asleep)"],
    ["screen locked", "the screen is locked"],
    ["external display only", undefined],
    ["another user locked", undefined],
  ])("reads %s", (state, machine) => {
    const { displays, sessions } = DESKTOP_STATES[state](UID);
    expect(
      paintVerdict({
        displays: parseDisplays(displays),
        locked: parseLocked(sessions, UID),
      }),
    ).toEqual(
      machine === undefined
        ? { state: "paints" }
        : { state: "cannot paint", machine },
    );
  });
});

describe("the probe", () => {
  it("reads the displays, and the console sessions out of the registry", async () => {
    const { host, commands } = fakeHost("screen locked");
    expect(await readDesktopPaint(host)).toEqual({
      state: "cannot paint",
      machine: "the screen is locked",
    });
    expect(commands).toEqual([
      { command: "system_profiler", args: ["SPDisplaysDataType", "-json"] },
      { command: "ioreg", args: ["-n", "Root", "-d1", "-a"] },
      {
        command: "plutil",
        args: ["-extract", "IOConsoleUsers", "json", "-o", "-", "-"],
        input: REGISTRY,
      },
    ]);
  });

  it("answers unknown on another platform, and asks no command", async () => {
    const { host, commands } = fakeHost("lid closed", { platform: "linux" });
    expect(await readDesktopPaint(host)).toEqual({
      state: "unknown",
      why: "no probe on linux",
    });
    expect(commands).toEqual([]);
  });

  it("answers unknown under the opt-out, and asks no command", async () => {
    const { host, commands } = fakeHost("lid closed", {
      env: { [DESKTOP_PAINT_ENV]: "off" },
    });
    expect(await readDesktopPaint(host)).toEqual({
      state: "unknown",
      why: `${DESKTOP_PAINT_ENV}=off`,
    });
    expect(commands).toEqual([]);
  });

  it("answers unknown when a command fails", async () => {
    const { host } = fakeHost("normal", {
      run: () => Promise.reject(new Error("ioreg: spawn ioreg ENOENT")),
    });
    expect(await readDesktopPaint(host)).toEqual({
      state: "unknown",
      why: "the probe failed: ioreg: spawn ioreg ENOENT",
    });
  });

  it("answers unknown when a command prints another shape", async () => {
    const { host } = fakeHost("normal", { run: () => Promise.resolve("{}") });
    expect(await readDesktopPaint(host)).toEqual({
      state: "unknown",
      why: "the probe failed: system_profiler printed no SPDisplaysDataType list",
    });
  });
});

describe("the admission decision", () => {
  const dark = {
    state: "cannot paint",
    machine: "the screen is locked",
  } as const;

  it("refuses an automated run, naming the machine state, the remedy and exit 75", () => {
    expect(paintAdmission(dark, "automated")).toEqual({
      outcome: "refuse",
      message:
        "Desktop: this run needs a window that macOS paints, and macOS cannot paint one now: the screen is locked. Open the lid or connect a display, wake the display, and unlock the session, then run the command again. Nothing was tested. Report this as blocked at admission, not as a test failure. Exit 75.",
    });
  });

  it("warns a manual hold, since its command may need no window", () => {
    expect(paintAdmission(dark, "manual")).toEqual({
      outcome: "warn",
      message:
        "Desktop: warning: macOS cannot paint a window now: the screen is locked. Obsidian draws nothing until then. Open the lid or connect a display, wake the display, and unlock the session if this session needs a window.",
    });
  });

  it.each([
    [{ state: "paints" }],
    [{ state: "unknown", why: "no probe on linux" }],
  ] as const)("lets a run go on when the desktop is %o", (paint) => {
    expect(paintAdmission(paint, "automated")).toBeUndefined();
    expect(paintAdmission(paint, "manual")).toBeUndefined();
  });
});

describe("desktop admission", () => {
  it("refuses an automated run before it joins the queue or holds the display awake", async () => {
    await using stack = new AsyncDisposableStack();
    const dir = await mkdtemp(join(tmpdir(), "desktop-paint-"));
    stack.defer(() => rm(dir, { recursive: true, force: true }));
    const { host, commands } = fakeHost("lid closed");

    await expect(
      acquireDesktopSlot({
        admission: { ...DESKTOP_ADMISSION, tokenEnv: "ZOTLIT_TEST_PAINT_SLOT" },
        dir,
        command: "pnpm docs-walk",
        silenceMs: 60_000,
        paintHost: host,
      }),
    ).rejects.toThrow(
      new DesktopCannotPaintError(
        paintAdmission(
          {
            state: "cannot paint",
            machine:
              "no display is awake (Color LCD: asleep), and the screen is locked",
          },
          "automated",
        )!.message,
      ),
    );
    expect(await readdir(dir)).toEqual([]);
    expect(commands.map(({ command }) => command)).not.toContain("caffeinate");
  });

  it("admits a manual hold with a warning, and holds the display awake until release", async () => {
    await using stack = new AsyncDisposableStack();
    const dir = await mkdtemp(join(tmpdir(), "desktop-paint-"));
    stack.defer(() => rm(dir, { recursive: true, force: true }));
    const { host, commands, assertion } = fakeHost("screen locked");
    const logged: string[] = [];

    const slot = await acquireDesktopSlot({
      admission: {
        ...DESKTOP_ADMISSION,
        memoryGate: false,
        tokenEnv: "ZOTLIT_TEST_PAINT_SLOT",
      },
      dir,
      worktree: dir,
      command: "pnpm fixture open",
      manual: true,
      signals: false,
      log: (message) => logged.push(message),
      paintHost: host,
    });
    stack.defer(() => slot.release());

    expect(logged).toEqual([
      paintAdmission(
        { state: "cannot paint", machine: "the screen is locked" },
        "manual",
      )!.message,
    ]);
    expect(commands.filter(({ command }) => command === "caffeinate")).toEqual([
      { command: "caffeinate", args: ["-d", "-i", "-w", String(PID)] },
    ]);
    expect(assertion.kills).toBe(0);
    slot.release();
    expect(assertion.kills).toBe(1);
  });
});

describe("the line after a failed run", () => {
  it("names the machine state when the display went dark during the run", async () => {
    const { host, set } = fakeHost("normal");
    expect(await paintAfterFailure(host)).toBeUndefined();
    set("lid closed");
    expect(await paintAfterFailure(host)).toBe(
      "Desktop: at the end of this failed run macOS cannot paint a window: no display is awake (Color LCD: asleep), and the screen is locked. Cases that need a painted window fail for that reason, not for the code. Open the lid or connect a display, wake the display, and unlock the session, then run it again.",
    );
  });
});

describe("the display assertion", () => {
  it("lasts as long as the holder's process, and ends once at release", () => {
    const { host, commands, assertion } = fakeHost("normal");
    const awake = holdDisplayAwake(host);
    expect(commands).toEqual([
      { command: "caffeinate", args: ["-d", "-i", "-w", String(PID)] },
    ]);
    expect(assertion.kills).toBe(0);
    awake.release();
    expect(assertion.kills).toBe(1);
  });

  it("leaves an assertion that ended by itself alone", () => {
    const { host, assertion } = fakeHost("normal");
    const awake = holdDisplayAwake(host);
    assertion.exitCode = 0;
    awake.release();
    expect(assertion.kills).toBe(0);
  });

  it.each<[string, Partial<PaintHost>]>([
    ["on another platform", { platform: "linux" }],
    ["under the opt-out", { env: { [DESKTOP_PAINT_ENV]: "off" } }],
  ])("starts no assertion %s", (_name, overrides) => {
    const { host, commands } = fakeHost("normal", overrides);
    holdDisplayAwake(host).release();
    expect(commands).toEqual([]);
  });
});
