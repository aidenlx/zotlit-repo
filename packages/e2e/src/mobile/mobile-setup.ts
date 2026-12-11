import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { regex } from "@zotlit/config/regex";

import {
  adb,
  androidEnv,
  androidHome,
  EMULATOR_PORT,
  inObsidian,
  OBSIDIAN_PACKAGE,
  savedLogcat,
  SERIAL,
  waitForDevice,
} from "./android.ts";

import { OBSIDIAN_APK_SHA256, OBSIDIAN_VERSION } from "#obsidian-version.ts";
import { e2eResultsDir } from "#results-dir.ts";

const AVD = "ZotLitE2E36";
const IMAGE = `system-images;android-36;google_apis;${process.arch === "arm64" ? "arm64-v8a" : "x86_64"}`;
const root = resolve(import.meta.dirname, "../../../..");
const pluginDirs: Record<string, string> = {
  zotlit: join(root, "apps/obsidian/dist-dev"),
  "zotlit-reader": join(root, "apps/reader/dist-dev"),
};
const PACK_ID = "zotlit-resources";
const servedDirs: Record<string, string> = {
  ...pluginDirs,
  [PACK_ID]: join(root, "apps/resources/dist-dev"),
};
const apkCache = join(root, ".scratch/android-e2e");
const LOCK_MESSAGE = "another Mobile run holds the emulator";

async function obsidianApk(): Promise<string> {
  const path = join(apkCache, `Obsidian-${OBSIDIAN_VERSION}.apk`);
  if (!existsSync(path)) {
    const answer = await fetch(
      `https://github.com/obsidianmd/obsidian-releases/releases/download/v${OBSIDIAN_VERSION}/Obsidian-${OBSIDIAN_VERSION}.apk`,
    );
    if (!answer.ok)
      throw new Error(`The APK download failed: ${answer.status}`);
    await mkdir(apkCache, { recursive: true });
    await writeFile(path, new Uint8Array(await answer.arrayBuffer()));
  }
  const digest = createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
  if (digest !== OBSIDIAN_APK_SHA256)
    throw new Error(`${path} has sha256 ${digest}, not ${OBSIDIAN_APK_SHA256}`);
  return path;
}

async function bootEmulator(evidence: string) {
  const devices = await adb(["devices"]).catch(() => "");
  if (devices.includes(SERIAL)) throw new Error(LOCK_MESSAGE);
  const avds = await new Promise<string>((done, failed) => {
    const list = spawn(`${androidHome}/emulator/emulator`, ["-list-avds"], {
      env: androidEnv,
    });
    let out = "";
    list.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    list.on("error", failed);
    list.on("close", () => {
      done(out);
    });
  });
  if (!avds.split("\n").includes(AVD)) {
    const create = spawn(
      `${androidHome}/cmdline-tools/latest/bin/avdmanager`,
      ["create", "avd", "-n", AVD, "-k", IMAGE],
      { env: androidEnv, stdio: ["pipe", "ignore", "inherit"] },
    );
    create.stdin.end("no\n");
    const code = await new Promise((done) => create.on("close", done));
    if (code !== 0)
      throw new Error(
        `avdmanager could not create ${AVD}. Install the image first: sdkmanager '${IMAGE}'`,
      );
  }
  const log = createWriteStream(join(evidence, "emulator.log"));
  const emulator = spawn(
    `${androidHome}/emulator/emulator`,
    [
      "-avd",
      AVD,
      "-no-window",
      "-no-audio",
      "-no-snapshot",
      "-wipe-data",
      "-memory",
      "2560",
      "-gpu",
      "swiftshader_indirect",
      "-no-metrics",
      "-port",
      String(EMULATOR_PORT),
    ],
    { env: androidEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  for (const stream of [emulator.stdout, emulator.stderr])
    stream.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      log.write(chunk);
    });
  const exited = new Promise<number | null>((done) =>
    emulator.on("close", done),
  );
  const stop = async () => {
    await adb(["emu", "kill"]).catch(() => undefined);
    await Promise.race([exited, delay(30_000, undefined, { ref: false })]);
    emulator.kill();
    log.end();
  };
  try {
    const first = await Promise.race([
      waitForDevice(
        () => adb(["shell", "getprop", "sys.boot_completed"], 5_000),
        {
          ready: (value) => value.trim() === "1",
          what: "the emulator to finish its boot",
          timeoutMs: 240_000,
        },
      ).then(() => "booted" as const),
      exited,
    ]);
    if (first !== "booted")
      throw new Error(
        output.includes("Running multiple emulators with the same AVD")
          ? LOCK_MESSAGE
          : `The emulator stopped with code ${first}; see emulator.log`,
      );
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}

async function recordVersions(evidence: string) {
  const floor = (
    JSON.parse(
      await readFile(join(root, "apps/obsidian/package.json"), "utf8"),
    ) as { obsidian: { mobileFloor: { androidWebView: string } } }
  ).obsidian.mobileFloor.androidWebView;
  const versionOf = async (pkg: string) =>
    regex("versionName=(\\S+)").exec(
      await adb(["shell", "dumpsys", "package", pkg]),
    )?.[1] ?? "";
  const versions = {
    android: (
      await adb(["shell", "getprop", "ro.build.version.release"])
    ).trim(),
    webView:
      regex(
        "Current WebView package \\(name, version\\): \\(\\S+, (\\S+)\\)",
      ).exec(await adb(["shell", "dumpsys", "webviewupdate"]))?.[1] ?? "",
    chrome: await versionOf("com.android.chrome"),
    obsidian: await versionOf(OBSIDIAN_PACKAGE),
  };
  await writeFile(
    join(evidence, "android.json"),
    `${JSON.stringify(versions, null, 2)}\n`,
  );
  if (versions.webView.split(".")[0] !== floor)
    throw new Error(
      `The emulator has WebView ${versions.webView}; the Mobile floor is ${floor}`,
    );
}

async function servePlugin() {
  const server = createServer((request, response) => {
    const [, id = "", name = ""] = new URL(
      request.url ?? "/",
      "http://host",
    ).pathname.split("/");
    response.setHeader("Access-Control-Allow-Origin", "*");
    const dir = Object.hasOwn(servedDirs, id) ? servedDirs[id] : undefined;
    if (!dir || !["main.js", "manifest.json", "styles.css"].includes(name)) {
      response.writeHead(404).end();
      return;
    }
    readFile(join(dir, name)).then(
      (body) => response.writeHead(200).end(body),
      () => response.writeHead(500).end(),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

/**
 * Installs ZotLit Resource Pack turned off, as the Mobile Fixture does: the
 * online library reads its search component from the pack. ZotLit loads after
 * the pack is complete. The write of its main.js outlasts one call to the page,
 * so the page writes in the background and the host waits for the size of the
 * file.
 */
async function installPack(origin: string) {
  const dir = `.obsidian/plugins/${PACK_ID}`;
  await inObsidian(({ app }, { dir }) => app.vault.adapter.mkdir(dir), { dir });
  for (const name of ["manifest.json", "main.js"]) {
    const path = `${dir}/${name}`;
    const { size } = await stat(join(servedDirs[PACK_ID]!, name));
    await inObsidian(
      ({ app }, { url, path }) => {
        void fetch(url)
          .then((answer) => answer.arrayBuffer())
          .then((bytes) => app.vault.adapter.writeBinary(path, bytes));
      },
      { url: `${origin}/${PACK_ID}/${name}`, path },
    );
    await waitForDevice(
      () =>
        inObsidian(
          async ({ app }, { path }) =>
            (await app.vault.adapter.stat(path))?.size ?? 0,
          { path },
        ),
      {
        ready: (written) => written === size,
        what: `ZotLit Resource Pack to write ${name} of ${size} bytes`,
        timeoutMs: 300_000,
      },
    );
  }
}

export default async function setup() {
  const evidence = e2eResultsDir();
  await mkdir(evidence, { recursive: true });
  const server = await servePlugin();
  const stopEmulator = await bootEmulator(evidence).catch((error: unknown) => {
    server.close();
    throw error;
  });
  const teardown = async () => {
    const forwards = await adb(["forward", "--list"]).catch(() => "");
    for (const line of forwards.split("\n")) {
      const [serial, local] = line.trim().split(" ");
      if (serial === SERIAL && local)
        await adb(["forward", "--remove", local]).catch(() => undefined);
    }
    await adb(["reverse", "--remove-all"]).catch(() => undefined);
    server.close();
    await stopEmulator();
  };
  try {
    await adb(["install", "-r", await obsidianApk()], 120_000);
    await adb([
      "shell",
      "echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line",
    ]);
    await adb([
      "shell",
      "am",
      "set-debug-app",
      "--persistent",
      "com.android.chrome",
    ]);
    await recordVersions(evidence);
    await adb([
      "shell",
      "am",
      "start",
      "-n",
      `${OBSIDIAN_PACKAGE}/.MainActivity`,
    ]);
    await waitForDevice(
      () =>
        inObsidian(
          () =>
            Array.from(document.querySelectorAll("button")).some(
              (button) => button.textContent.trim() === "Create a vault",
            ),
          undefined,
        ),
      { ready: (shown) => shown, what: "Obsidian to show its onboarding" },
    );
    await inObsidian(
      async (_context, { vaultName }) => {
        const shown = async (label: string) => {
          for (let attempt = 0; attempt < 40; attempt++) {
            const element = Array.from(
              document.querySelectorAll<HTMLElement>("button, div"),
            ).findLast(
              (candidate) =>
                candidate.textContent.trim() === label &&
                candidate.offsetParent !== null,
            );
            if (element) return element;
            await new Promise((wait) => setTimeout(wait, 250));
          }
          throw new Error(`The onboarding shows no "${label}"`);
        };
        (await shown("Create a vault")).click();
        (await shown("Continue without sync")).click();
        let input =
          document.querySelector<HTMLInputElement>("input[type=text]");
        for (let attempt = 0; !input && attempt < 40; attempt++) {
          await new Promise((wait) => setTimeout(wait, 250));
          input = document.querySelector<HTMLInputElement>("input[type=text]");
        }
        if (!input) throw new Error("The onboarding shows no vault name field");
        input.value = vaultName;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        (await shown("App storage")).click();
        (await shown("Create a vault")).click();
      },
      { vaultName: "ZotLit E2E" },
    );
    await waitForDevice(
      () =>
        inObsidian(
          ({ app }) => ({
            name: app.vault.getName(),
            ready: app.workspace.layoutReady,
          }),
          undefined,
        ),
      {
        ready: ({ name, ready }) => name === "ZotLit E2E" && ready,
        what: "Obsidian to open the new vault and finish its start-up",
      },
    );
    const { port } = server.address() as AddressInfo;
    for (const reversed of [8898, 8897, port])
      await adb(["reverse", `tcp:${reversed}`, `tcp:${reversed}`]);
    await installPack(`http://127.0.0.1:${port}`);
    await inObsidian(
      async ({ app }, { origin, ids }) => {
        for (const id of ids) {
          const dir = `.obsidian/plugins/${id}`;
          await app.vault.adapter.mkdir(dir);
          for (const name of ["main.js", "manifest.json", "styles.css"]) {
            const answer = await fetch(`${origin}/${id}/${name}`);
            if (!answer.ok) throw new Error(`${id}/${name}: ${answer.status}`);
            await app.vault.adapter.writeBinary(
              `${dir}/${name}`,
              await answer.arrayBuffer(),
            );
          }
        }
        const plugins = app.plugins as typeof app.plugins & {
          setEnable(enabled: boolean): Promise<void>;
          enablePluginAndSave(id: string): Promise<void>;
        };
        await plugins.loadManifests();
        await plugins.setEnable(true);
        for (const id of ids) await plugins.enablePluginAndSave(id);
      },
      { origin: `http://127.0.0.1:${port}`, ids: Object.keys(pluginDirs) },
    );
    await waitForDevice(
      () =>
        inObsidian(
          ({ app }, { ids }) =>
            ids.every(
              (id) =>
                (
                  app.plugins.plugins as Record<
                    string,
                    { _loaded?: boolean } | undefined
                  >
                )[id]?._loaded === true,
            ),
          { ids: Object.keys(pluginDirs) },
        ),
      {
        ready: (loaded) => loaded,
        what: "ZotLit and ZotLit Reader to finish loading",
      },
    );
  } catch (error) {
    await writeFile(
      join(evidence, "logcat.txt"),
      await savedLogcat().catch(() => ""),
    );
    await teardown();
    throw error;
  }
  return teardown;
}
