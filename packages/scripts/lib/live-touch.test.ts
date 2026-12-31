import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const LIVE = join(
  import.meta.dirname,
  "../../../.agents/skills/obsidian-debug-mobile/scripts/live.mjs",
);

type Point = readonly [x: number, y: number];

interface Phone {
  tap(target: string | Point): Promise<void>;
  drag(from: Point, to: Point): Promise<void>;
  touch(...fingers: (readonly [number, number, number])[][]): Promise<void>;
  press(key: string): Promise<void>;
}

async function connect(device: object): Promise<Phone> {
  const live = (await import(pathToFileURL(LIVE).href)) as {
    connect(device: object): Promise<Phone>;
  };
  return live.connect(device);
}

/** An iPhone SE with an ios-phone.py that runs the code of live.mjs in a page of its own, and records each other job. */
async function iphone(visibility: "visible" | "hidden") {
  const stack = new AsyncDisposableStack();
  const dir = stack.use(mkdtempDisposableSync(join(tmpdir(), "zt-live-")));
  const token = randomUUID();
  const jobs: { do: string }[] = [];
  const insets: Record<string, string> = { "--safe-area-inset-top": "20px" };
  const page = {
    innerWidth: 375,
    innerHeight: 667,
    devicePixelRatio: 2,
    screen: { width: 375, height: 667 },
    window: { orientation: 0 },
    document: { visibilityState: visibility, body: {} },
    getComputedStyle: () => ({
      getPropertyValue: (name: string) => insets[name] ?? "",
    }),
  };
  const answer = async (line: string) => {
    const job = JSON.parse(line) as { do: string; code: string };
    if (job.do === "eval") {
      const value = (await runInNewContext(job.code, page)) as string;
      return { code: 0, line: value };
    }
    jobs.push(job);
    return { touched: true, matches: 1, elements: [] };
  };
  const server = createServer((socket) => {
    createInterface({ input: socket }).once("line", (line) => {
      void answer(line).then((value) =>
        socket.end(`${JSON.stringify({ value })}\n`),
      );
    });
  });
  server.listen(`/tmp/zotlit-ios-${token.slice(0, 13)}.sock`);
  await once(server, "listening");
  stack.defer(async () => {
    server.close();
    await once(server, "close");
  });
  const phone = await connect({
    platform: "ios",
    serial: "fake",
    dir: dir.path,
    hold: { token },
  });
  return {
    phone,
    jobs,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

const APPS = {
  obsidian: "md.obsidian",
  launcher: "com.google.android.apps.nexuslauncher",
};

/** A phone with a program `adb` that records the shell commands and shows a button at the lower edge. */
async function android(front: keyof typeof APPS) {
  const stack = new DisposableStack();
  const dir = stack.use(mkdtempDisposableSync(join(tmpdir(), "zt-live-")));
  const [log, windows, elements] = ["log", "windows", "elements"].map((name) =>
    join(dir.path, name),
  );
  writeFileSync(log!, "");
  writeFileSync(
    windows!,
    `Window #1 Window{a1 u0 front}:
    mOwnerUid=1 package=${APPS[front]} appop=NONE
  mCurrentFocus=Window{a1 u0 front}
  InsetsSource id=1 type=navigationBars frame=[0,2274][1080,2400] visible=true flags= sideHint=BOTTOM
  mDisplayFrame=Rect(0, 0 - 1080, 2400)
`,
  );
  writeFileSync(
    elements!,
    `<hierarchy><node text="Home" class="android.view.View" bounds="[400,2280][600,2400]" /><node text="Search" class="android.view.View" bounds="[400,1000][600,1100]" /></hierarchy>`,
  );
  writeFileSync(
    join(dir.path, "adb"),
    `#!/bin/sh
case "$*" in
*uiautomator*) cat '${elements}' ;;
*"dumpsys window"*) cat '${windows}' ;;
*) echo "$*" >> '${log}' ;;
esac
`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${dir.path}${delimiter}${process.env.PATH}`);
  const phone = await connect({
    platform: "android",
    serial: "fake",
    dir: dir.path,
  });
  return {
    phone,
    sent: () => readFileSync(log!, "utf8"),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

afterEach(() => vi.unstubAllEnvs());

describe("live.mjs on an iPhone", () => {
  it("sends a tap and a drag to Obsidian", async () => {
    await using it = await iphone("visible");
    await it.phone.tap([340, 42]);
    await it.phone.drag([180, 500], [180, 200]);
    await it.phone.tap("Search");
    expect(it.jobs.map((job) => job.do)).toEqual(["touch", "touch", "tap"]);
  });

  it.each<[string, (phone: Phone) => Promise<void>]>([
    ["a tap at a point", (phone) => phone.tap([180, 300])],
    ["a tap by name", (phone) => phone.tap("Search")],
    ["a drag", (phone) => phone.drag([180, 500], [180, 200])],
  ])("refuses %s while another app is in front", async (_, act) => {
    await using it = await iphone("hidden");
    await expect(act(it.phone)).rejects.toThrow("Obsidian is not in front");
    expect(it.jobs).toEqual([]);
  });

  it("sends no drag from the lower edge", async () => {
    await using it = await iphone("visible");
    await expect(it.phone.drag([180, 650], [180, 300])).rejects.toThrow(
      "48 px edge of iOS",
    );
    expect(it.jobs).toEqual([]);
  });
});

describe("live.mjs on Android", () => {
  it("sends a tap by name and a key to Obsidian", async () => {
    using it = await android("obsidian");
    await it.phone.tap("Search");
    await it.phone.press("Back");
    expect(it.sent()).toContain("input swipe 500 1050 500 1050 60");
    expect(it.sent()).toContain("input keyevent KEYCODE_BACK");
  });

  it.each<[string, (phone: Phone) => Promise<void>]>([
    ["a tap by name", (phone) => phone.tap("Search")],
    ["a key", (phone) => phone.press("Back")],
  ])("refuses %s while another app is in front", async (_, act) => {
    using it = await android("launcher");
    await expect(act(it.phone)).rejects.toThrow(APPS.launcher);
    expect(it.sent()).toBe("");
  });

  it("sends no tap by name to a button of the system", async () => {
    using it = await android("obsidian");
    await expect(it.phone.tap("Home")).rejects.toThrow("navigationBars");
    expect(it.sent()).toBe("");
  });
});
