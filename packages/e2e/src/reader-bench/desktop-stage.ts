import type { Instance } from "#startup-instance";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { CdpSession } from "@zotlit/scripts/obsidian-cdp";

import type { Point } from "./gestures.ts";
import { PINCH_MS } from "./gestures.ts";
import type { Stage } from "./stage.ts";

import { cdpEval, instanceLayout, launchInstance } from "#startup-instance";

const PLUGINS = ["zotlit-reader-pack", "zotlit-reader"];
const FRAME_MS = 16;
const CTRL = 2;
const WINDOW = [1280, 900] as const;
const LAYOUT_TIMEOUT_MS = 60_000;
const STROKE_TURNS = 5;
const STROKE_PAUSE_MS = 250;

/** The zoom comes from Ctrl and the wheel, as from a trackpad. */
export async function desktopStage(
  scratch: string,
  papers: readonly string[],
): Promise<Stage & AsyncDisposable> {
  await using setup = new AsyncDisposableStack();
  const root = join(scratch, `desktop-${randomBytes(4).toString("hex")}`);
  const layout = instanceLayout(root, randomBytes(8).toString("hex"));
  setup.defer(() => rm(root, { recursive: true, force: true }));
  await mkdir(layout.vaultPath, { recursive: true });
  for (const paper of papers)
    await cp(paper, join(layout.vaultPath, basename(paper)));

  let running: { instance: Instance; page: CdpSession } | undefined;
  const quit = async () => {
    running?.page[Symbol.dispose]();
    await running?.instance.quit();
    running = undefined;
  };
  setup.defer(quit);
  const evaluate = <T>(code: string) => cdpEval<T>(running!.page, code);
  const wheel = ([x, y]: Point, deltaY: number, modifiers = 0) =>
    running!.page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY,
      modifiers,
    });
  const start = async () => {
    const instance = await launchInstance(layout, {
      devtools: true,
      log: console.error,
    });
    running = { instance, page: await instance.devtools() };
    for (
      const end = performance.now() + LAYOUT_TIMEOUT_MS;
      !(await evaluate<boolean>("!!window.app?.workspace?.layoutReady").catch(
        () => false,
      ));
      await delay(100)
    )
      if (performance.now() > end)
        throw new Error("the vault did not open in 60 s");
  };
  // Obsidian opens a dialog over a vault that turns its plugins on, so the first start is not measured.
  await start();
  await evaluate("app.plugins.setEnable(true)");
  await quit();
  const parts = setup.move();

  return {
    async load({ folder }) {
      await quit();
      for (const id of PLUGINS)
        await cp(
          join(folder, id),
          join(layout.vaultPath, ".obsidian", "plugins", id),
          { recursive: true, force: true },
        );
      await start();
      await evaluate(
        `(async () => {
          require("@electron/remote").getCurrentWindow().setSize(${WINDOW.join(", ")});
          await app.plugins.enablePluginAndSave("zotlit-reader");
          return true;
        })()`,
      );
    },
    version: async () => ({
      model: execFileSync("sysctl", ["-n", "hw.model"], {
        encoding: "utf8",
      }).trim(),
      os: execFileSync("sw_vers", ["-productVersion"], {
        encoding: "utf8",
      }).trim(),
      webView: await evaluate<string>("process.versions.chrome"),
    }),
    eval: evaluate,
    touchable: ({ box }) => box,
    async pinch(at, [from, to]) {
      const turns = Math.round(PINCH_MS / FRAME_MS);
      const deltaY = (-100 * Math.log(to / from)) / turns;
      for (let turn = 0; turn < turns; turn++) {
        void wheel(at, deltaY, CTRL);
        await delay(FRAME_MS);
      }
    },
    strokes: { 1: 1, [-1]: 1 },
    wheelTurns: STROKE_TURNS,
    async flick({ at, travelPx }, { strokes, way }) {
      for (let stroke = 0; stroke < strokes; stroke++) {
        for (let turn = 0; turn < STROKE_TURNS; turn++) {
          void wheel(at, (way * travelPx) / STROKE_TURNS);
          await delay(FRAME_MS);
        }
        await delay(STROKE_PAUSE_MS);
      }
    },
    [Symbol.asyncDispose]: () => parts.disposeAsync(),
  };
}
