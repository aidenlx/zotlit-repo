#!/usr/bin/env node
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { openRdpSession } from "@zotlit/scripts/zotero-rdp";

import { resolveEnv, zoteroSandboxConfig } from "./vite-zotero-plugin.ts";

const THEMES = { light: 1, dark: 0 } as const;
const WINDOW = { width: 800, height: 600 } as const;

const args = await yargs(hideBin(process.argv))
  .usage(
    `$0 --port <debuggerPort>

Shoot each state of the settings pane (src/prefs/pane/scenes.tsx) in the settings window of a running Zotero, in light and dark.

  pnpm exec turbo run build:dev --filter=@zotlit/zotero
  pnpm zotero-profile open pane --addon apps/zotero/dist-dev/addon
  node apps/zotero/scripts/pane-shots.ts --port <debuggerPort of the line above>

ZOTLIT_PAIRED_ZOTERO and ZOTERO_APP of zotero-profile choose the version of Zotero. The scenes come from the source, and the stylesheet from the add-on that Zotero loaded, so build and open again after a change.`,
  )
  .option("port", {
    type: "number",
    demandOption: true,
    describe: "the debugger port that zotero-profile open prints",
  })
  .option("scene", {
    type: "string",
    default: "",
    describe: "shoot only the scenes whose name starts with this",
  })
  .option("locale", {
    choices: ["en-US", "zh-CN"] as const,
    default: "en-US" as const,
  })
  .option("out", {
    type: "string",
    default: join(import.meta.dirname, "../.scratch/pane-shots"),
    describe: "folder of the PNG files",
  })
  .strict()
  .version(false)
  .parseAsync();

const out = resolve(args.out);
await mkdir(out, { recursive: true });

await using cleanup = new AsyncDisposableStack();
const bundleDir = await mkdtemp(join(tmpdir(), "zotlit-pane-scenes-"));
cleanup.defer(() => rm(bundleDir, { recursive: true, force: true }));
const config = zoteroSandboxConfig(
  resolve(import.meta.dirname, ".."),
  resolveEnv("development"),
  {
    entry: "src/prefs/pane/scenes.tsx",
    iifeName: "zotlitPaneScenes",
    fileName: "scenes.js",
    exports: [],
  },
);
await build({
  ...config,
  logLevel: "warn",
  build: { ...config.build, outDir: bundleDir },
});

using session = await openRdpSession(args.port);
async function run<T>(body: string): Promise<T> {
  const { result, exceptionMessage } = await session.evaluateAsync(
    `(async () => ${body})()`,
  );
  if (typeof result !== "string" || result.startsWith("ERR:"))
    throw new Error(String(exceptionMessage ?? result));
  return JSON.parse(result) as T;
}

const settings = `Services.wm.getMostRecentWindow("zotero:pref")`;
const { names, version } = await run<{ names: string[]; version: string }>(`{
  const until = (test) => new Promise((resolve) => {
    const timer = setInterval(() => {
      if (!test()) return;
      clearInterval(timer);
      resolve();
    }, 50);
  });
  Services.locale.requestedLocales = [${JSON.stringify(args.locale)}];
  ${settings}?.close();
  await until(() => !${settings});
  const { id } = Zotero.PreferencePanes.pluginPanes.find((pane) => pane.pluginID === "zotlit@aidenlx.site");
  Zotero.Utilities.Internal.openPreferences(id);
  await until(() => ${settings}?.document.querySelector("#zotlit-prefs section"));
  const window = ${settings};
  window.resizeTo(${WINDOW.width}, ${WINDOW.height});
  Services.scriptloader.loadSubScript(${JSON.stringify(pathToFileURL(join(bundleDir, "scenes.js")).href)}, window);
  return { names: window.zotlitPaneScenes.names, version: Zotero.version };
}`);

const chosen = names.filter((name) => name.startsWith(args.scene));
if (chosen.length === 0)
  throw new Error(`no scene starts with "${args.scene}": ${names.join(", ")}`);
for (const [theme, pref] of Object.entries(THEMES))
  for (const name of chosen) {
    const file = join(
      out,
      `z${version.split(".")[0]}-${theme}-${args.locale.slice(0, 2)}-${name}.png`,
    );
    await run(`{
      Zotero.Prefs.set("browser.theme.toolbar-theme", ${pref}, true);
      const window = ${settings};
      const pane = window.document.getElementById("zotlit-prefs");
      window.zotlitPaneScenes.show(${JSON.stringify(name)}, pane);
      await window.document.l10n.translateFragment(pane);
      window.document.activeElement?.blur();
      const frame = () => new Promise((resolve) => window.requestAnimationFrame(resolve));
      await new Promise((resolve) => setTimeout(resolve, 200));
      await frame();
      const image = await window.browsingContext.currentWindowGlobal.drawSnapshot(
        new window.DOMRect(0, 0, window.innerWidth, window.innerHeight), 2, "white",
      );
      const canvas = window.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d").drawImage(image, 0, 0);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      await IOUtils.write(${JSON.stringify(file)}, new Uint8Array(await blob.arrayBuffer()));
      return true;
    }`);
  }
console.log(`${chosen.length * 2} shots of ${chosen.length} scenes in ${out}`);
