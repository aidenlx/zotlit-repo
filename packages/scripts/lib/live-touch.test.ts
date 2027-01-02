import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { androidScreenDump } from "./__fixtures__/android-screen-dump.ts";

const MOBILE = join(
  import.meta.dirname,
  "../../../.agents/skills/obsidian-debug-mobile/scripts",
);
const LIVE = join(MOBILE, "live.mjs");

type Point = readonly [x: number, y: number];

interface Phone {
  tap(target: string | Point): Promise<void>;
  drag(from: Point, to: Point): Promise<void>;
  touch(...fingers: (readonly [number, number, number])[][]): Promise<void>;
  press(key: string): Promise<void>;
}

const { connect, watchTouches } = (await import(pathToFileURL(LIVE).href)) as {
  connect: (device: object) => Promise<Phone>;
  watchTouches: unknown;
};

interface Job {
  do: string;
  name?: string;
  code: string;
  fingers: [ms: number, x: number, y: number][][];
}

async function fakeIphoneSe(
  visibility: "visible" | "hidden",
  { fingersSeen = 2, offsetY = 0, scrolls = "", lateMs = 0 } = {},
) {
  const stack = new AsyncDisposableStack();
  const dir = stack.use(mkdtempDisposableSync(join(tmpdir(), "zt-live-")));
  const token = randomUUID();
  const jobs: Job[] = [];
  const insets: Record<string, string> = { "--safe-area-inset-top": "20px" };
  const [innerWidth, innerHeight] = [375, 667];
  const view = Object.assign(new EventTarget(), { screenX: 0, screenY: 0 });
  const document = {
    visibilityState: visibility,
    body: { hasClass: () => false },
    defaultView: view,
    querySelectorAll: () => [{ ownerDocument: document }],
  };
  const split = { containerEl: { ownerDocument: document } };
  const page = createContext({
    innerWidth,
    innerHeight,
    devicePixelRatio: 2,
    screen: { width: innerWidth, height: innerHeight },
    window: { orientation: 0 },
    document,
    activeDocument: document,
    app: {
      setting: { modalEl: { ownerDocument: document } },
      workspace: { leftSplit: split, rightSplit: split },
    },
    performance,
    setTimeout,
    AbortController,
    getComputedStyle: () => ({
      getPropertyValue: (name: string) => insets[name] ?? "",
    }),
  });
  const see = ([, x, y]: Job["fingers"][number][number]) =>
    view.dispatchEvent(
      Object.assign(new Event("pointerdown"), {
        clientX: x * innerWidth,
        clientY: y * innerHeight + offsetY,
      }),
    );
  const answer = async (line: string) => {
    const job = JSON.parse(line) as Job;
    if (job.do === "eval") {
      const value = (await runInContext(job.code, page)) as string;
      return { code: 0, line: value };
    }
    jobs.push(job);
    if (job.do === "touch")
      for (const finger of job.fingers.slice(0, fingersSeen))
        if (lateMs > 0) setTimeout(() => see(finger[0]!), lateMs);
        else see(finger[0]!);
    if (scrolls === "under a finger")
      view.dispatchEvent(
        Object.assign(new Event("touchstart"), { touches: [{}] }),
      );
    if (scrolls !== "") view.dispatchEvent(new Event("scroll"));
    const refused = job.name === "Clock" ? [0.5, 0.01] : undefined;
    return {
      touched: refused === undefined,
      refused,
      matches: 1,
      elements: [],
    };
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

async function fakeAndroid(front: keyof typeof APPS) {
  const stack = new DisposableStack();
  const dir = stack.use(mkdtempDisposableSync(join(tmpdir(), "zt-live-")));
  const [log, windows, elements] = ["log", "windows", "elements"].map((name) =>
    join(dir.path, name),
  );
  writeFileSync(log!, "");
  writeFileSync(windows!, androidScreenDump(APPS[front]));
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
    await using it = await fakeIphoneSe("visible");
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
    await using it = await fakeIphoneSe("hidden");
    await expect(act(it.phone)).rejects.toThrow("Obsidian is not in front");
    expect(it.jobs).toEqual([]);
  });

  it("tells the zone of a name that ios-phone.py did not touch", async () => {
    await using it = await fakeIphoneSe("visible");
    await expect(it.phone.tap("Clock")).rejects.toThrow(
      "188, 7 is in a zone of the system (the safe area that the page reports: 0, 0, 375, 20)",
    );
  });

  it("sends no drag from the lower edge", async () => {
    await using it = await fakeIphoneSe("visible");
    await expect(it.phone.drag([180, 650], [180, 300])).rejects.toThrow(
      "48 px edge of iOS",
    );
    expect(it.jobs).toEqual([]);
  });
});

describe("live.mjs after a touch", () => {
  it.each([
    [
      "the page did not see it",
      { fingersSeen: 0 },
      "the page did not see the touch",
    ],
    ["the page saw it at another place", { offsetY: 9 }, "at 180, 309"],
  ] as const)("stops when %s", async (_, page, message) => {
    await using it = await fakeIphoneSe("visible", page);
    await expect(it.phone.tap([180, 300])).rejects.toThrow(message);
    expect(it.jobs).toHaveLength(1);
  });

  it("stops when the page saw only the one of two fingers that scrolls it", async () => {
    await using it = await fakeIphoneSe("visible", {
      fingersSeen: 1,
      scrolls: "under a finger",
    });
    await expect(
      it.phone.touch(
        [
          [0, 180, 200],
          [78, 180, 100],
        ],
        [
          [0, 180, 400],
          [78, 180, 500],
        ],
      ),
    ).rejects.toThrow("the page did not see the touch at 180, 400");
  });

  it("takes a stroke that iOS hides from the page, on content that still scrolls", async () => {
    await using it = await fakeIphoneSe("visible", {
      fingersSeen: 1,
      scrolls: "after the finger",
    });
    await it.phone.touch(
      [
        [0, 180, 500],
        [78, 180, 200],
      ],
      [
        [330, 180, 500],
        [408, 180, 200],
      ],
    );
    expect(it.jobs).toHaveLength(1);
  });

  it("stops when the page did not see a still tap while content scrolls", async () => {
    await using it = await fakeIphoneSe("visible", {
      fingersSeen: 0,
      scrolls: "after the finger",
    });
    await expect(it.phone.tap([180, 300])).rejects.toThrow(
      "the page did not see the touch",
    );
  });

  it("waits for a still tap that the page sees late while content scrolls", async () => {
    await using it = await fakeIphoneSe("visible", {
      scrolls: "after the finger",
      lateMs: 200,
    });
    await it.phone.tap([180, 300]);
    expect(it.jobs).toHaveLength(1);
  });

  it("takes a touch that the page saw some pixels away", async () => {
    await using it = await fakeIphoneSe("visible", { offsetY: 8 });
    await it.phone.touch([[0, 180, 200]], [[0, 180, 400]]);
    expect(it.jobs).toHaveLength(1);
  });
});

describe("ios-phone.py", () => {
  it("puts a fast finger down at its first point when its first report comes late", () => {
    const flick = [
      [330, 0.5, 0.9],
      [342, 0.5, 0.9],
      [442, 0.5, 0.1],
    ];
    const reports = execFileSync(
      "python3",
      [
        "-c",
        `import json, sys
from ios_touch import Fingers
flick, times = json.loads(sys.argv[1])
fingers = Fingers([flick])
print(json.dumps([fingers.report(ms) for ms in times]))`,
        JSON.stringify([flick, [320, 346, 392, 450]]),
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: "1",
          PYTHONPATH: MOBILE,
        },
      },
    );
    expect(JSON.parse(reports)).toEqual([
      [],
      [[0, [0.5, 0.9], true]],
      [[0, [0.5, 0.5], true]],
      [[0, [0.5, 0.1], false]],
    ]);
  });
});

describe("live.mjs on Android", () => {
  it("counts each new contact even when a flick after pointercancel has no pointerdown", () => {
    const view = new EventTarget();
    const all = () => [{ ownerDocument: { defaultView: view } }];
    const page = createContext({ all, AbortController });
    runInContext(`(${String(watchTouches)})(all, () => [0, 0], false)`, page);
    const send = (type: string, data = {}) =>
      view.dispatchEvent(Object.assign(new Event(type), data));
    const first = { clientX: 206, clientY: 681 };
    const second = { clientX: 206, clientY: 400 };
    send("pointerdown", first);
    send("touchstart", { touches: [first], changedTouches: [first] });
    send("touchend", { touches: [] });
    send("pointercancel");
    send("touchstart", { touches: [first], changedTouches: [first] });
    send("touchstart", { touches: [first, second], changedTouches: [second] });
    expect(runInContext("zotlitTouches.touches.fingersDown", page)).toEqual([
      [206, 681],
      [206, 681],
      [206, 400],
    ]);
  });

  it("sends a tap by name and a key to Obsidian", async () => {
    using it = await fakeAndroid("obsidian");
    await it.phone.tap("Search");
    await it.phone.press("Back");
    expect(it.sent()).toContain("input swipe 500 1050 500 1050 60");
    expect(it.sent()).toContain("input keyevent KEYCODE_BACK");
  });

  it.each<[string, (phone: Phone) => Promise<void>]>([
    ["a tap by name", (phone) => phone.tap("Search")],
    ["a key", (phone) => phone.press("Back")],
  ])("refuses %s while another app is in front", async (_, act) => {
    using it = await fakeAndroid("launcher");
    await expect(act(it.phone)).rejects.toThrow(APPS.launcher);
    expect(it.sent()).toBe("");
  });

  it("sends no tap by name to a button of the system", async () => {
    using it = await fakeAndroid("obsidian");
    await expect(it.phone.tap("Home")).rejects.toThrow("navigationBars");
    expect(it.sent()).toBe("");
  });
});
