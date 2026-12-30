import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { cp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { admitMemoryRun } from "@zotlit/scripts/memory-admission";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { openRdpSession } from "@zotlit/scripts/zotero-rdp";
import { startZotero } from "@zotlit/scripts/zotero-start";

import { run } from "./bundles.ts";
import { openCaptureFolder, selectGroups, THEMES } from "./capture-folder.ts";
import { PANE_LIB } from "./pane-lib.ts";
import { ZOTERO_DIRS } from "./paths.ts";
import type { CaptureOptions, Target } from "./target.ts";

const VIEWS = [
  { id: "en", locale: "en-US", width: 800 },
  { id: "zh", locale: "zh-CN", width: 800 },
  { id: "wide", locale: "en-US", width: 1000 },
] as const;
type View = (typeof VIEWS)[number];

const HEIGHT = 900;
const SCALE = 2;

interface PaneZotero extends AsyncDisposable {
  /** Evaluates `body`, whose value must be JSON. */
  evaluate: <T>(body: string) => Promise<T>;
}

async function stop(zotero: ChildProcess): Promise<void> {
  if (zotero.exitCode !== null || zotero.signalCode !== null) return;
  const exit = once(zotero, "exit");
  zotero.kill();
  await exit;
}

async function openPaneZotero(
  addonDir: string,
  runDir: string,
): Promise<PaneZotero> {
  await rm(runDir, { recursive: true, force: true });
  await using cleanup = new AsyncDisposableStack();
  const { zotero, debuggerPort } = await startZotero(runDir, {
    addonDir,
    headless: true,
    prefs: { "intl.locale.requested": "en-US", "ui.prefersReducedMotion": 1 },
  });
  cleanup.defer(() => stop(zotero));
  const session = cleanup.use(await openRdpSession(debuggerPort));
  const owned = cleanup.move();
  return {
    evaluate: async <T>(body: string) => {
      const { result, exceptionMessage } = await session.evaluateAsync(
        `(async () => ${body})()`,
      );
      if (typeof result !== "string" || result.startsWith("ERR:"))
        throw new Error(String(exceptionMessage ?? result));
      return JSON.parse(result) as T;
    },
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

const settings = `Services.wm.getMostRecentWindow("zotero:pref")`;

/** Opens the settings window on the pane, and gives the names of its scenes. */
const openPane = (
  zotero: PaneZotero,
  { locale, width }: View,
  scripts: readonly string[],
) =>
  zotero.evaluate<string[]>(`{
    const until = async (test) => {
      while (!test()) await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const companion = () => Zotero.PreferencePanes.pluginPanes.find((pane) => pane.pluginID === "zotlit@aidenlx.site");
    await until(companion);
    Services.locale.requestedLocales = [${JSON.stringify(locale)}];
    ${settings}?.close();
    await until(() => !${settings});
    Zotero.Utilities.Internal.openPreferences(companion().id);
    await until(() => ${settings}?.document.querySelector("#zotlit-prefs section"));
    const window = ${settings};
    window.resizeTo(${width}, ${HEIGHT});
    await until(() => window.innerWidth === ${width} && window.innerHeight === ${HEIGHT});
    for (const script of ${JSON.stringify(scripts)}) Services.scriptloader.loadSubScript(script, window);
    return window.zotlitPaneScenes.names;
  }`);

async function capture(options: CaptureOptions): Promise<string[]> {
  const bundleDir = join(ZOTERO_DIRS.bundles, options.bundle.label);
  const runDir = join(ZOTERO_DIRS.runs, `capture-${options.bundle.label}`);
  await using zotero = await openPaneZotero(join(bundleDir, "addon"), runDir);
  const lib = join(runDir, "pane-lib.js");
  await writeFile(lib, PANE_LIB);
  const scripts = [join(bundleDir, "scenes.js"), lib].map(
    (path) => pathToFileURL(path).href,
  );

  const names = await openPane(zotero, VIEWS[0], scripts);
  const groupOf = (name: string) => name.split(".")[0]!;
  const groups = selectGroups([...new Set(names.map(groupOf))], options.groups);
  const themes = options.themes ?? THEMES;
  const chosen = names.filter((name) => groups.includes(groupOf(name)));
  const keysOf = (
    scenes: readonly string[],
    shown: readonly string[],
  ): string[] =>
    VIEWS.flatMap(({ id }) =>
      shown.flatMap((theme) => scenes.map((name) => `${name}.${id}.${theme}`)),
    );
  const folder = await openCaptureFolder(options, {
    setup: {
      "Zotero version": await zotero.evaluate<string>("Zotero.version"),
      platform: process.platform,
      views: JSON.stringify(VIEWS),
      height: String(HEIGHT),
      scale: String(SCALE),
    },
    expected: keysOf(names, THEMES),
    keys: keysOf(chosen, themes),
  });

  const failures: string[] = [];
  for (const view of VIEWS) {
    await openPane(zotero, view, scripts);
    for (const theme of themes) {
      await zotero.evaluate(
        `{ await ${settings}.__pane.setTheme("${theme}"); return true; }`,
      );
      for (const scene of chosen) {
        const key = `${scene}.${view.id}.${theme}`;
        const request = {
          scene,
          theme,
          scale: SCALE,
          json: folder.file(key, "json"),
          png: folder.file(key, "png"),
        };
        try {
          await zotero.evaluate(
            `{ await ${settings}.__pane.capture(${JSON.stringify(request)}); return true; }`,
          );
          folder.captured(key);
        } catch (error) {
          failures.push(...folder.missed([key], error));
        }
      }
    }
  }
  await folder.finish();
  return failures;
}

export const zoteroTarget: Target = {
  dirs: ZOTERO_DIRS,
  buildSteps: ["pnpm exec turbo run build:dev --filter=@zotlit/zotero"],
  floor: 0,
  sceneList: () =>
    [
      "The scenes are in apps/zotero/src/prefs/pane/scenes.tsx, and each side draws the scenes of its own source.",
      `A key is <scene>.<view>.<theme>, for the themes ${THEMES.join(" and ")} and the views:`,
      ...VIEWS.map(
        ({ id, locale, width }) =>
          `  ${id}: ${locale}, a settings window ${width} px wide`,
      ),
    ].join("\n"),
  copyBuild: async (worktree, out, { log }) => {
    const app = join(worktree, "apps/zotero");
    await cp(join(app, "dist-dev/addon"), join(out, "addon"), {
      recursive: true,
    });
    const repo = await getWorkspaceRoot(import.meta.dirname);
    await run(
      ["node", join(repo, "apps/zotero/scripts/build-scenes.ts"), app, out],
      repo,
      log,
    );
  },
  prepare: async () => undefined,
  admit: async () => {
    await admitMemoryRun();
    return { [Symbol.dispose]: () => undefined };
  },
  capture,
};
